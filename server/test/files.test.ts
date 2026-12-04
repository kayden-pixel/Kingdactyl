import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FileManager, FileAccessError } from '../src/files/manager.js';
import type { Config } from '../src/config.js';

function makeConfig(root: string): Config {
  return {
    serverDir: root,
    dataDir: path.join(root, '_data'),
    jarName: 'paper.jar',
    backupDir: path.join(root, '_data', 'backups'),
  } as unknown as Config;
}

function makeRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'kingdactyl-files-'));
}

test('lists a directory with sizes and modification times', async () => {
  const root = makeRoot();
  fs.writeFileSync(path.join(root, 'server.properties'), 'max-players=20\n');
  fs.mkdirSync(path.join(root, 'plugins'));

  const manager = new FileManager(makeConfig(root));
  const listing = await manager.list('');

  const names = listing.entries.map((entry) => entry.name);
  assert.deepEqual(names, ['plugins', 'server.properties']);

  const properties = listing.entries.find((entry) => entry.name === 'server.properties');
  assert.equal(properties?.type, 'file');
  assert.equal(properties?.size, 15);
  assert.ok(properties?.modifiedAt);

  fs.rmSync(root, { recursive: true, force: true });
});

test('rejects path traversal with a 403', async () => {
  const root = makeRoot();
  const manager = new FileManager(makeConfig(root));

  await assert.rejects(
    () => manager.read('../../../etc/passwd'),
    (error: unknown) => {
      assert.ok(error instanceof FileAccessError);
      assert.equal(error.statusCode, 403);
      return true;
    },
  );

  fs.rmSync(root, { recursive: true, force: true });
});

test('rejects an absolute path that escapes the root', async () => {
  const root = makeRoot();
  const manager = new FileManager(makeConfig(root));

  await assert.rejects(
    () => manager.read('/etc/passwd'),
    (error: unknown) => {
      assert.ok(error instanceof FileAccessError);
      return true;
    },
  );

  fs.rmSync(root, { recursive: true, force: true });
});

test('rejects a symlink that points outside the server directory', async (t) => {
  const root = makeRoot();
  const outside = makeRoot();
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'not yours');

  try {
    fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'link.txt'));
  } catch {
    // Windows only allows symlink creation with elevated rights. The
    // protection this test covers is exercised on the Linux VPS, so the
    // test is skipped rather than failed when it cannot set up its case.
    t.skip('symlink creation is not permitted on this platform');
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
    return;
  }

  const manager = new FileManager(makeConfig(root));
  await assert.rejects(
    () => manager.read('link.txt'),
    (error: unknown) => {
      assert.ok(error instanceof FileAccessError);
      assert.equal(error.statusCode, 403);
      return true;
    },
  );

  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

test('writes a file and creates a backup of the previous content', async () => {
  const root = makeRoot();
  fs.writeFileSync(path.join(root, 'server.properties'), 'max-players=20\n');

  const manager = new FileManager(makeConfig(root));
  const backupPath = await manager.write('server.properties', 'max-players=40\n');

  assert.ok(backupPath);
  assert.equal(
    fs.readFileSync(path.join(root, 'server.properties'), 'utf8'),
    'max-players=40\n',
  );
  assert.equal(fs.readFileSync(backupPath, 'utf8'), 'max-players=20\n');

  fs.rmSync(root, { recursive: true, force: true });
});

test('detects the syntax highlighting language from the extension', async () => {
  const root = makeRoot();
  fs.writeFileSync(path.join(root, 'config.yml'), 'a: 1\n');
  fs.writeFileSync(path.join(root, 'data.json'), '{}\n');
  fs.writeFileSync(path.join(root, 'server.properties'), 'a=1\n');
  fs.writeFileSync(path.join(root, 'readme.txt'), 'hello\n');

  const manager = new FileManager(makeConfig(root));

  assert.equal((await manager.read('config.yml')).language, 'yaml');
  assert.equal((await manager.read('data.json')).language, 'json');
  assert.equal((await manager.read('server.properties')).language, 'properties');
  assert.equal((await manager.read('readme.txt')).language, 'text');

  fs.rmSync(root, { recursive: true, force: true });
});

test('searches recursively and matches partial names', async () => {
  const root = makeRoot();
  fs.mkdirSync(path.join(root, 'plugins', 'LuckPerms'), { recursive: true });
  fs.writeFileSync(path.join(root, 'plugins', 'LuckPerms.jar'), 'x');

  const manager = new FileManager(makeConfig(root));
  const results = await manager.search('luck');

  assert.equal(results.length, 1);
  assert.equal(results[0]?.name, 'LuckPerms.jar');

  fs.rmSync(root, { recursive: true, force: true });
});

test('refuses to delete a directory that still has contents', async () => {
  const root = makeRoot();
  fs.mkdirSync(path.join(root, 'plugins'));
  fs.writeFileSync(path.join(root, 'plugins', 'a.jar'), 'x');

  const manager = new FileManager(makeConfig(root));
  await assert.rejects(
    () => manager.remove('plugins'),
    (error: unknown) => {
      assert.ok(error instanceof FileAccessError);
      assert.equal(error.statusCode, 409);
      return true;
    },
  );

  fs.rmSync(root, { recursive: true, force: true });
});

test('creates and renames directories', async () => {
  const root = makeRoot();
  const manager = new FileManager(makeConfig(root));

  await manager.mkdir('backups');
  assert.ok(fs.existsSync(path.join(root, 'backups')));

  await manager.rename('backups', 'archives');
  assert.ok(fs.existsSync(path.join(root, 'archives')));
  assert.ok(!fs.existsSync(path.join(root, 'backups')));

  fs.rmSync(root, { recursive: true, force: true });
});
