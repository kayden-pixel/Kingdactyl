import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { Header } from 'tar';
import { BackupManager } from '../src/backups/manager.js';
import { MinecraftController } from '../src/minecraft/controller.js';
import { openDatabase } from '../src/db.js';
import type { Config } from '../src/config.js';

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kd-backup-'));
  const config = {
    serverDir: path.join(root, 'mc'),
    dataDir: path.join(root, 'data'),
    backupDir: path.join(root, 'archives'),
    backupRetentionDays: 30,
    backupMaxBytes: 1024 ** 3,
    jarName: 'missing.jar',
  } as Config;
  fs.mkdirSync(config.serverDir);
  fs.mkdirSync(config.dataDir);
  const db = openDatabase(path.join(config.dataDir, 'panel.db'));
  const controller = new MinecraftController({ config });
  const backups = new BackupManager(config, db, controller);
  const cleanup = () => {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  };
  return { root, config, db, controller, backups, cleanup };
}

test('backup restoration stages a complete tree, retains the previous tree and rejects corruption', async () => {
  const f = fixture();
  try {
    fs.mkdirSync(path.join(f.config.serverDir, 'world'));
    fs.writeFileSync(path.join(f.config.serverDir, 'world', 'level.dat'), 'original-world');
    const archive = await f.backups.create({ origin: 'manual', includesWorlds: true });
    fs.writeFileSync(path.join(f.config.serverDir, 'world', 'level.dat'), 'changed-world');
    fs.writeFileSync(path.join(f.config.serverDir, 'new-after-backup.txt'), 'new');
    await f.backups.restore(archive.id);
    assert.equal(
      fs.readFileSync(path.join(f.config.serverDir, 'world', 'level.dat'), 'utf8'),
      'original-world',
    );
    assert.equal(fs.existsSync(path.join(f.config.serverDir, 'new-after-backup.txt')), false);
    const previous = fs
      .readdirSync(f.root)
      .find((n) => n.startsWith('.kingdactyl-before-restore-'))!;
    assert.equal(
      fs.readFileSync(path.join(f.root, previous, 'world', 'level.dat'), 'utf8'),
      'changed-world',
    );
    fs.appendFileSync(f.backups.pathFor(archive.id)!, 'corrupt');
    await assert.rejects(f.backups.restore(archive.id), /checksum/);
    assert.equal(
      fs.readFileSync(path.join(f.config.serverDir, 'world', 'level.dat'), 'utf8'),
      'original-world',
    );
  } finally {
    f.cleanup();
  }
});

test('a checksum-valid archive containing a link is rejected before changing the server', async () => {
  const f = fixture();
  try {
    fs.writeFileSync(path.join(f.config.serverDir, 'keep.txt'), 'keep');
    const archive = await f.backups.create({ origin: 'manual', includesWorlds: true });
    const header = new Header({
      path: 'escape',
      type: 'SymbolicLink',
      linkpath: '../outside',
      mode: 0o777,
      size: 0,
    });
    header.encode();
    const bytes = gzipSync(Buffer.concat([Buffer.from(header.block!), Buffer.alloc(1024)]));
    fs.writeFileSync(f.backups.pathFor(archive.id)!, bytes);
    f.db
      .prepare('UPDATE backups SET checksum=? WHERE id=?')
      .run(createHash('sha256').update(bytes).digest('hex'), archive.id);
    await assert.rejects(f.backups.restore(archive.id), /unsafe paths/);
    assert.equal(fs.readFileSync(path.join(f.config.serverDir, 'keep.txt'), 'utf8'), 'keep');
  } finally {
    f.cleanup();
  }
});

test('offline maintenance prevents concurrent Minecraft startup', async () => {
  const f = fixture();
  try {
    await f.controller.runOfflineMaintenance(async () => {
      await assert.rejects(f.controller.start(), /active backup/);
      const competing = new MinecraftController({ config: f.config });
      await assert.rejects(competing.start(), /locked/);
      await assert.rejects(
        f.backups.create({ origin: 'manual', includesWorlds: true }),
        /maintenance/,
      );
    });
    await assert.rejects(f.controller.start(), /jar not found/);
  } finally {
    f.cleanup();
  }
});
