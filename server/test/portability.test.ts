import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/db.js';
import {
  exportDatabase,
  importDatabase,
  inspectDatabase,
  listSnapshotFiles,
  readSnapshotFile,
  validateSnapshot,
  writeSnapshotFile,
} from '../src/db/portability.js';

/**
 * Database export, import and recovery.
 *
 * The panel's records must survive a round trip through a snapshot, and a
 * broken file must be refused rather than half-restored.
 */
let root: string;
let db: ReturnType<typeof openDatabase>;

before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'kingdactyl-db-'));
  db = openDatabase(path.join(root, 'panel.db'));
  db.prepare(
    'INSERT INTO users (username, password_hash, role, created_at, account_id) VALUES (?, ?, ?, ?, ?)',
  ).run('owner', 'hash', 'owner', new Date().toISOString(), 'account-1');
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('owner_account_id', 'account-1');
  db.prepare('INSERT INTO scheduled_tasks (name, type, schedule, timezone, created_at) VALUES (?, ?, ?, ?, ?)').run(
    'daily restart',
    'command',
    '0 6 * * *',
    'UTC',
    new Date().toISOString(),
  );
});

after(() => {
  db.close();
});

test('an export carries every table', () => {
  const snapshot = exportDatabase(db);
  assert.equal(snapshot.format, 'kingdactyl-db');
  assert.equal(snapshot.tables.users.length, 1);
  assert.equal(snapshot.tables.settings.length, 1);
  assert.equal(snapshot.tables.scheduled_tasks.length, 1);
});

test('a snapshot round trips back into a database', () => {
  const snapshot = exportDatabase(db);

  db.prepare('DELETE FROM scheduled_tasks').run();
  db.prepare('DELETE FROM settings').run();
  assert.equal((db.prepare('SELECT COUNT(*) AS c FROM scheduled_tasks').get() as { c: number }).c, 0);

  const result = importDatabase(db, snapshot);
  assert.ok(result.rows > 0);
  assert.equal((db.prepare('SELECT COUNT(*) AS c FROM scheduled_tasks').get() as { c: number }).c, 1);
  assert.equal((db.prepare('SELECT COUNT(*) AS c FROM settings').get() as { c: number }).c, 1);
});

test('an import replaces the rows instead of adding to them', () => {
  const snapshot = exportDatabase(db);
  importDatabase(db, snapshot);
  importDatabase(db, snapshot);
  assert.equal((db.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number }).c, 1);
});

test('a file that is not a snapshot is refused', () => {
  assert.throws(() => validateSnapshot({ hello: 'world' }), /not a KingDactyl database snapshot/);
  assert.throws(() => validateSnapshot(null), /not a KingDactyl database snapshot/);
  assert.throws(() => validateSnapshot({ format: 'kingdactyl-db', version: 1 }), /no tables/);
});

test('a snapshot file can be written, listed and read back', () => {
  const snapshot = exportDatabase(db);
  const file = writeSnapshotFile(root, snapshot);
  assert.ok(fs.existsSync(file));

  const listed = listSnapshotFiles(root);
  assert.equal(listed.length, 1);

  const read = readSnapshotFile(file);
  assert.equal(read.tables.users.length, 1);
});

test('the database reports its own integrity', () => {
  const status = inspectDatabase(db, path.join(root, 'panel.db'));
  assert.equal(status.engine, 'sqlite');
  assert.equal(status.integrity, 'ok');
  assert.ok(status.sizeBytes > 0);
  assert.ok(status.tables.some((table) => table.name === 'users' && table.rows === 1));
});
