import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/db.js';
import { ResourceLockService, ResourceLockError, normalise } from '../src/security/locks.js';

/**
 * Resource lock tests.
 *
 * A lock protects a resource from everybody except the owner. Locking a
 * directory protects everything inside it.
 */
let db: ReturnType<typeof openDatabase> | undefined;
let locks: ResourceLockService;
let root: string;

before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'kingdactyl-locks-'));
  db = openDatabase(path.join(root, 'locks.db'));
  locks = new ResourceLockService(db);
});

after(() => {
  db?.close();
});

test('a locked file is refused for a staff account', () => {
  locks.lock({ path: 'plugins/Example.jar', kind: 'plugin', reason: 'trusted build', actor: 'owner' });

  const check = locks.check({ path: 'plugins/Example.jar', isOwner: false });
  assert.equal(check.allowed, false);
  assert.equal(check.lock?.reason, 'trusted build');

  const owner = locks.check({ path: 'plugins/Example.jar', isOwner: true });
  assert.equal(owner.allowed, true);
});

test('the refusal explains which lock blocked it', () => {
  assert.throws(
    () => locks.assertAllowed({ path: 'plugins/Example.jar', isOwner: false }),
    (error: unknown) => {
      assert.ok(error instanceof ResourceLockError);
      assert.match(error.message, /locked by owner/);
      return true;
    },
  );
});

test('locking a directory protects everything inside it', () => {
  locks.lock({ path: 'plugins', kind: 'plugin', actor: 'owner' });

  assert.throws(
    () =>
      locks.assertAllowedDeep({
        path: 'plugins/SomePlugin/config.yml',
        isOwner: false,
        serverDir: root,
      }),
    (error: unknown) => error instanceof ResourceLockError,
  );

  // The owner is never blocked by a lock.
  locks.assertAllowedDeep({
    path: 'plugins/SomePlugin/config.yml',
    isOwner: true,
    serverDir: root,
  });
});

test('a sibling directory is not affected by a lock', () => {
  locks.assertAllowedDeep({
    path: 'config/paper-global.yml',
    isOwner: false,
    serverDir: root,
  });
});

test('locking the same path again updates the reason', () => {
  locks.lock({ path: 'plugins/Example.jar', kind: 'plugin', reason: 'second reason', actor: 'owner' });
  const lock = locks.find('plugins/Example.jar');
  assert.equal(lock?.reason, 'second reason');
  assert.equal(locks.list().filter((entry) => entry.path === 'plugins/Example.jar').length, 1);
});

test('unlocking frees the resource again', () => {
  assert.equal(locks.unlock('plugins/Example.jar'), true);
  assert.equal(locks.unlock('plugins/Example.jar'), false);
  assert.equal(locks.check({ path: 'plugins/Example.jar', isOwner: false }).allowed, true);
});

test('paths are normalised so the same resource has one key', () => {
  assert.equal(normalise('/plugins//Example.jar/'), 'plugins/Example.jar');
  assert.equal(normalise('plugins\\Example.jar'), 'plugins/Example.jar');
});
