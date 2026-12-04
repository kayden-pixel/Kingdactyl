import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db.js';
import { KingDactylServer } from '../src/server.js';
import { hashPassword } from '../src/auth/password.js';

/**
 * End-to-end tests for the security features: resource locks, staff roles and
 * section permissions, session revocation and the database operations.
 *
 * The panel is started for real against a temporary directory, so the
 * permission checks, the lock refusals and the audit trail are all covered
 * end to end.
 */
let baseUrl: string;
let server: KingDactylServer | undefined;
let db: ReturnType<typeof openDatabase> | undefined;
let root: string;

async function call(
  method: string,
  urlPath: string,
  body?: unknown,
  withCookie = '',
): Promise<{ status: number; body: any; cookie: string }> {
  const response = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(withCookie ? { Cookie: withCookie } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

  const setCookie = response.headers.get('set-cookie');
  const cookie = setCookie ? setCookie.split(';')[0]! : withCookie;
  const text = await response.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text;
  }
  return { status: response.status, body: parsed, cookie };
}

/**
 * The sessions are cached, because the login endpoint is rate limited and the
 * tests sign in several times.
 */
const cached = new Map<string, string>();

async function signIn(username: string, password: string): Promise<string> {
  const existing = cached.get(username);
  if (existing) return existing;
  const result = await call('POST', '/api/auth/login', { username, password });
  assert.equal(result.status, 200, `login for ${username} failed: ${JSON.stringify(result.body)}`);
  cached.set(username, result.cookie);
  return result.cookie;
}

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'kingdactyl-security-'));
  fs.writeFileSync(path.join(root, 'server.properties'), 'max-players=20\nmotd=Test SMP\n');
  fs.mkdirSync(path.join(root, 'plugins'));
  fs.writeFileSync(path.join(root, 'plugins', 'Example.jar'), 'not really a jar');

  process.env.KINGDACTYL_DATA_DIR = path.join(root, '_data');
  process.env.KINGDACTYL_SERVER_DIR = root;
  process.env.KINGDACTYL_PORT = '0';
  process.env.KINGDACTYL_HOST = '127.0.0.1';
  process.env.KINGDACTYL_SESSION_SECRET = 'test-secret-value-for-security-tests';
  process.env.KINGDACTYL_BOOTSTRAP_USER = 'owner';
  process.env.KINGDACTYL_BOOTSTRAP_PASSWORD = 'a-very-long-test-password';

  const config = loadConfig();
  db = openDatabase(config.databaseFile);
  server = new KingDactylServer(config, db);

  const ownerHash = await hashPassword('a-very-long-test-password');
  db.prepare(
    'INSERT INTO users (username, password_hash, role, created_at, account_id) VALUES (?, ?, ?, ?, ?)',
  ).run('owner', ownerHash, 'owner', new Date().toISOString(), 'account-owner');

  const staffHash = await hashPassword('another-long-test-password');
  db.prepare(
    'INSERT INTO users (username, password_hash, role, created_at, account_id) VALUES (?, ?, ?, ?, ?)',
  ).run('manager', staffHash, 'manager', new Date().toISOString(), 'account-manager');

  const modHash = await hashPassword('third-long-test-password');
  db.prepare(
    'INSERT INTO users (username, password_hash, role, created_at, account_id) VALUES (?, ?, ?, ?, ?)',
  ).run('moderator', modHash, 'moderator', new Date().toISOString(), 'account-moderator');

  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('owner_account_id', 'account-owner');

  await server.start();
  const address = (server as unknown as { httpServer: { address: () => { port: number } | null } })
    .httpServer.address();
  const port = address && typeof address === 'object' ? address.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;
});

after(async () => {
  await server?.stop();
  db?.close();
  if (root) {
    try {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      // A locked file on Windows must not fail the suite.
    }
  }
});

test('the owner can list and create a resource lock', async () => {
  const owner = await signIn('owner', 'a-very-long-test-password');

  const created = await call(
    'POST',
    '/api/locks',
    { path: 'plugins/Example.jar', kind: 'plugin', reason: 'trusted build' },
    owner,
  );
  assert.equal(created.status, 201);
  assert.equal(created.body.lock.path, 'plugins/Example.jar');

  const listed = await call('GET', '/api/locks', undefined, owner);
  assert.equal(listed.status, 200);
  assert.equal(listed.body.locks.length, 1);
  assert.ok(listed.body.pluginFiles.includes('plugins/Example.jar'));
});

test('a locked file refuses a staff member and the attempt is audited', async () => {
  const manager = await signIn('manager', 'another-long-test-password');

  const result = await call(
    'PUT',
    '/api/files/write',
    { path: 'plugins/Example.jar', content: 'replaced' },
    manager,
  );
  assert.equal(result.status, 403);
  assert.equal(result.body.error, 'resource_locked');
  assert.match(result.body.message, /locked by owner/);

  const owner = await signIn('owner', 'a-very-long-test-password');
  const audit = await call('GET', '/api/audit?page=1&pageSize=50', undefined, owner);
  const entries = audit.body.items ?? audit.body.entries ?? [];
  assert.ok(
    entries.some((entry: { action: string }) => entry.action === 'security.lock_violation'),
    'the refused attempt must be written to the audit log',
  );
});

test('the owner is never blocked by a lock', async () => {
  const owner = await signIn('owner', 'a-very-long-test-password');
  const result = await call(
    'PUT',
    '/api/files/write',
    { path: 'plugins/Example.jar', content: 'owner edit' },
    owner,
  );
  assert.equal(result.status, 200);
});

test('locking a folder protects everything inside it', async () => {
  const owner = await signIn('owner', 'a-very-long-test-password');
  await call('POST', '/api/locks', { path: 'plugins', kind: 'plugin' }, owner);

  const manager = await signIn('manager', 'another-long-test-password');
  const result = await call(
    'PUT',
    '/api/files/write',
    { path: 'plugins/Other.jar', content: 'nope' },
    manager,
  );
  assert.equal(result.status, 403);
  assert.equal(result.body.error, 'resource_locked');
});

test('the owner can unlock a resource again', async () => {
  const owner = await signIn('owner', 'a-very-long-test-password');
  const removed = await call('DELETE', '/api/locks?path=plugins', undefined, owner);
  assert.equal(removed.status, 200);

  const manager = await signIn('manager', 'another-long-test-password');
  const result = await call(
    'PUT',
    '/api/files/write',
    { path: 'plugins/Other.jar', content: 'allowed now' },
    manager,
  );
  assert.equal(result.status, 200);
});

test('a staff member cannot reach the lock management at all', async () => {
  const manager = await signIn('manager', 'another-long-test-password');
  const listed = await call('GET', '/api/locks', undefined, manager);
  assert.equal(listed.status, 403);

  const created = await call('POST', '/api/locks', { path: 'plugins', kind: 'plugin' }, manager);
  assert.equal(created.status, 403);
});

test('the lower ranks cannot sign in to the panel', async () => {
  const result = await call('POST', '/api/auth/login', {
    username: 'moderator',
    password: 'third-long-test-password',
  });
  assert.equal(result.status, 403);
  assert.equal(result.body.error, 'no_panel_access');
});

test('a section narrows what a staff member can reach', async () => {
  const owner = await signIn('owner', 'a-very-long-test-password');

  // The manager keeps only the console section.
  const updated = await call(
    'PATCH',
    '/api/permissions/users/2',
    { sections: ['console'] },
    owner,
  );
  assert.equal(updated.status, 200);

  const manager = await signIn('manager', 'another-long-test-password');
  const files = await call('GET', '/api/files/list?path=', undefined, manager);
  assert.equal(files.status, 403, 'the files section was removed');

  const console = await call('GET', '/api/console/logs', undefined, manager);
  assert.equal(console.status, 200, 'the console section is still held');
});

test('the owner can revoke every session of an account', async () => {
  const owner = await signIn('owner', 'a-very-long-test-password');
  const manager = await signIn('manager', 'another-long-test-password');

  const result = await call(
    'POST',
    '/api/security/revoke-sessions',
    { accountId: 'account-manager', reason: 'confirmed violation' },
    owner,
  );
  assert.equal(result.status, 200);
  assert.ok(result.body.revoked >= 1);

  const after = await call('GET', '/api/permissions/users', undefined, manager);
  assert.equal(after.status, 401, 'the revoked session must not work any more');
});

test('the database reports its status and exports a snapshot', async () => {
  const owner = await signIn('owner', 'a-very-long-test-password');

  const status = await call('GET', '/api/database', undefined, owner);
  assert.equal(status.status, 200);
  assert.equal(status.body.engine, 'sqlite');
  assert.equal(status.body.integrity, 'ok');
  assert.equal(status.body.allocation.recordsInAllocation, false);

  const exported = await call('GET', '/api/database/export', undefined, owner);
  assert.equal(exported.status, 200);
  assert.equal(exported.body.format, 'kingdactyl-db');
  assert.ok(exported.body.tables.users.length >= 3);
});

test('a snapshot can be imported back', async () => {
  const owner = await signIn('owner', 'a-very-long-test-password');

  const exported = await call('GET', '/api/database/export', undefined, owner);
  const imported = await call('POST', '/api/database/import', { snapshot: exported.body }, owner);
  assert.equal(imported.status, 200);
  assert.ok(imported.body.rows > 0);
  assert.ok(imported.body.undoSnapshot, 'the previous state must be kept as a snapshot');
});

test('a file that is not a snapshot is refused', async () => {
  const owner = await signIn('owner', 'a-very-long-test-password');
  const result = await call('POST', '/api/database/import', { snapshot: { hello: 'world' } }, owner);
  assert.equal(result.status, 500);
});

test('the plugin update check answers', async () => {
  const owner = await signIn('owner', 'a-very-long-test-password');
  const result = await call('GET', '/api/plugins/updates', undefined, owner);
  assert.equal(result.status, 200);
  assert.ok(Array.isArray(result.body.updates));
});

test('the configuration list names the real Paper configuration files', async () => {
  const owner = await signIn('owner', 'a-very-long-test-password');
  const result = await call('GET', '/api/config/list', undefined, owner);
  assert.equal(result.status, 200);
  const paths = result.body.files.map((file: { path: string }) => file.path);
  assert.ok(paths.includes('config/paper-global.yml'));
  assert.ok(paths.includes('config/paper-world-defaults.yml'));
});
