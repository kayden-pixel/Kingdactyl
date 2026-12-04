import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/db.js';

test('role migration creates an independently readable consistent SQLite snapshot', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kd-migration-'));
  const file = path.join(root, 'panel.db');
  const old = new DatabaseSync(file);
  old.exec(
    "CREATE TABLE users(id INTEGER PRIMARY KEY,username TEXT,password_hash TEXT,role TEXT CHECK(role IN ('owner','admin','moderator')),created_at TEXT,last_login_at TEXT); INSERT INTO users VALUES(1,'preserved','hash','owner','date',NULL)",
  );
  old.close();
  const db = openDatabase(file);
  try {
    const backup = fs.readdirSync(root).find((n) => n.endsWith('.bak'))!;
    assert.ok(backup);
    const snapshot = new DatabaseSync(path.join(root, backup), { readOnly: true });
    try {
      assert.equal(
        (snapshot.prepare('PRAGMA integrity_check').get() as { integrity_check: string })
          .integrity_check,
        'ok',
      );
      assert.equal(
        (snapshot.prepare('SELECT username FROM users').get() as { username: string }).username,
        'preserved',
      );
    } finally {
      snapshot.close();
    }
  } finally {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
