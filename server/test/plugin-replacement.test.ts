import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { openDatabase } from '../src/db.js';
import { PluginManager } from '../src/plugins/manager.js';
import { PluginUpdater } from '../src/plugins/updater.js';
import type { Config } from '../src/config.js';

// A real one-entry ZIP; no executable Java classes are included or run.
function jar(content: string) {
  const name = Buffer.from('plugin.yml'),
    raw = Buffer.from(content),
    compressed = deflateRawSync(raw),
    crc = crc32(raw);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(compressed.length, 18);
  local.writeUInt32LE(raw.length, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(compressed.length, 20);
  central.writeUInt32LE(raw.length, 24);
  central.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12);
  end.writeUInt32LE(local.length + name.length + compressed.length, 16);
  return Buffer.concat([local, name, compressed, central, name, end]);
}
function plugin(version: string, name = 'ExamplePlugin') {
  return jar(`name: ${name}\nversion: ${version}\nmain: example.Plugin\n`);
}
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kd-plugin-'));
  const config = {
    serverDir: path.join(root, 'mc'),
    dataDir: path.join(root, 'data'),
    modrinthUserAgent: 'Kingdactyl/test',
    curseforgeApiKey: '',
  } as Config;
  fs.mkdirSync(path.join(config.serverDir, 'plugins'), { recursive: true });
  const db = openDatabase(path.join(config.dataDir, 'panel.db'));
  return {
    root,
    config,
    db,
    manager: new PluginManager(config, db),
    updater: new PluginUpdater(config, db),
    close() {
      db.close();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

test('plugin replacement requires confirmation, creates a real rollback backup and restores it', async () => {
  const f = fixture();
  try {
    const one = plugin('1.0.0'),
      two = plugin('2.0.0');
    await f.manager.installUpload('Example.jar', one, 'owner');
    await assert.rejects(
      f.manager.installUpload('Example.jar', two, 'owner'),
      /Confirm replacement/,
    );
    assert.deepEqual(fs.readFileSync(path.join(f.manager.pluginsDir, 'Example.jar')), one);
    await f.manager.installUpload('Example.jar', two, 'owner', true);
    const backup = f.updater.backups()[0]!;
    assert.equal(backup.version, '1.0.0');
    assert.deepEqual(fs.readFileSync(backup.backupPath), one);
    await f.updater.rollback({ backupId: backup.id, actor: 'owner' });
    assert.deepEqual(fs.readFileSync(path.join(f.manager.pluginsDir, 'Example.jar')), one);
    assert.ok(f.updater.backups().length >= 2);
  } finally {
    f.close();
  }
});

test('oversized plugin metadata is rejected without retaining the archive handle', async () => {
  const f = fixture();
  try {
    const file = path.join(f.manager.pluginsDir, 'Large.jar');
    fs.writeFileSync(file, jar('x'.repeat(2 * 1024 * 1024)));
    const installed = await f.manager.listInstalled();
    assert.equal(installed[0]!.name, null);
    fs.unlinkSync(file);
    assert.equal(fs.existsSync(file), false);
  } finally {
    f.close();
  }
});

test('enabling a plugin never overwrites an occupied active JAR', async () => {
  const f = fixture();
  try {
    await f.manager.installUpload('Example.jar', plugin('1.0.0'), 'owner');
    await f.manager.installUpload('.Example.jar', plugin('2.0.0'), 'owner');
    await assert.rejects(f.manager.enable('.Example.jar', 'owner'), /Destination already exists/);
    assert.deepEqual(
      fs.readFileSync(path.join(f.manager.pluginsDir, 'Example.jar')),
      plugin('1.0.0'),
    );
    await assert.rejects(f.manager.remove('../Example.jar', 'owner'), /Invalid plugin/);
  } finally {
    f.close();
  }
});

test('a plugins-directory junction cannot escape the Minecraft root', async () => {
  const f = fixture();
  try {
    const outside = path.join(f.root, 'outside');
    fs.mkdirSync(outside);
    fs.rmdirSync(f.manager.pluginsDir);
    fs.symlinkSync(
      outside,
      path.join(f.config.serverDir, 'plugins'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    await assert.rejects(
      f.manager.installUpload('Example.jar', plugin('1.0.0'), 'owner'),
      /outside the server directory/,
    );
    assert.deepEqual(fs.readdirSync(outside), []);
  } finally {
    f.close();
  }
});
