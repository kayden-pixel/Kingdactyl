import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db.js';
import { KingDactylServer } from '../src/server.js';

/**
 * End-to-end API test.
 *
 * The panel is started for real against a temporary server directory and
 * exercised over HTTP, so the authentication, permission and validation
 * paths are all covered.
 */
let baseUrl: string;
let server: KingDactylServer | undefined;
let db: ReturnType<typeof openDatabase> | undefined;
let root: string;
let cookie = '';

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'kingdactyl-api-'));
  fs.writeFileSync(path.join(root, 'server.properties'), 'max-players=20\nmotd=Test SMP\n');
  fs.mkdirSync(path.join(root, 'plugins'));

  process.env.KINGDACTYL_DATA_DIR = path.join(root, '_data');
  process.env.KINGDACTYL_SERVER_DIR = root;
  process.env.KINGDACTYL_PORT = '0';
  process.env.KINGDACTYL_HOST = '127.0.0.1';
  process.env.KINGDACTYL_SESSION_SECRET = 'test-secret-value-for-integration-tests';
  process.env.KINGDACTYL_BOOTSTRAP_USER = 'owner';
  process.env.KINGDACTYL_BOOTSTRAP_PASSWORD = 'a-very-long-test-password';

  const config = loadConfig();
  db = openDatabase(config.databaseFile);
  server = new KingDactylServer(config, db);

  // Create the administrator account the way the entry point does.
  const { hashPassword } = await import('../src/auth/password.js');
  const passwordHash = await hashPassword('a-very-long-test-password');
  db.prepare(
    'INSERT INTO users (username, password_hash, role, created_at) VALUES (?, ?, ?, ?)',
  ).run('owner', passwordHash, 'owner', new Date().toISOString());

  // The port is 0, so the operating system picks a free one.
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

async function call(
  method: string,
  urlPath: string,
  body?: unknown,
): Promise<{ status: number; body: any }> {
  const response = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

  const setCookie = response.headers.get('set-cookie');
  if (setCookie) cookie = setCookie.split(';')[0]!;

  const text = await response.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text;
  }
  return { status: response.status, body: parsed };
}

test('health endpoint answers without authentication', async () => {
  const result = await call('GET', '/api/health');
  assert.equal(result.status, 200);
  assert.equal(result.body.status, 'ok');
});

test('rejects an unauthenticated request to a protected endpoint', async () => {
  const saved = cookie;
  cookie = '';
  const result = await call('GET', '/api/server/status');
  assert.equal(result.status, 401);
  cookie = saved;
});

test('rejects a wrong password', async () => {
  const saved = cookie;
  cookie = '';
  const result = await call('POST', '/api/auth/login', {
    username: 'owner',
    password: 'wrong-password-here',
  });
  // A failed login must not issue a session cookie.
  assert.equal(result.status, 401);
  assert.equal(cookie, '');
  cookie = saved;
});

test('signs in with the bootstrap account', async () => {
  // The helper stores the session cookie it receives, so the following
  // requests are authenticated.
  const result = await call('POST', '/api/auth/login', {
    username: 'owner',
    password: 'a-very-long-test-password',
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.user.role, 'owner');
  assert.ok(cookie.startsWith('kingdactyl_session='));
});

test('returns the signed-in user with their permissions', async () => {
  const result = await call('GET', '/api/auth/me');
  assert.equal(result.status, 200);
  assert.equal(result.body.user.username, 'owner');
  assert.ok(Array.isArray(result.body.permissions));
  assert.ok(result.body.permissions.includes('server:control'));
});

test('reports the server as offline with no fake metrics', async () => {
  const result = await call('GET', '/api/server/status');
  assert.equal(result.status, 200);
  assert.equal(result.body.state, 'offline');
  // A metric that cannot be measured must be null, never a placeholder.
  assert.equal(result.body.pid, null);
  assert.equal(result.body.uptimeMs, null);
});

test('lists the server directory through the file manager', async () => {
  const result = await call('GET', '/api/files/list?path=');
  assert.equal(result.status, 200);
  const names = result.body.entries.map((entry: { name: string }) => entry.name);
  assert.ok(names.includes('server.properties'));
});

test('rejects a traversal attempt through the API', async () => {
  const result = await call('GET', '/api/files/read?path=../../etc/passwd');
  assert.equal(result.status, 403);
});

test('lists the installed plugins in the plugins folder', async () => {
  const result = await call('GET', '/api/plugins/installed');
  assert.equal(result.status, 200);
  assert.ok(Array.isArray(result.body.plugins));
});

test('exposes the configuration file list', async () => {
  const result = await call('GET', '/api/config/list');
  assert.equal(result.status, 200);
  const paths = result.body.files.map((file: { path: string }) => file.path);
  assert.ok(paths.includes('server.properties'));
});

test('reads server.properties into editable fields', async () => {
  const result = await call('GET', '/api/config/server-properties');
  assert.equal(result.status, 200);
  const keys = result.body.fields.map((field: { key: string }) => field.key);
  assert.ok(keys.includes('max-players'));
});

test('saves a configuration value and creates a backup', async () => {
  const result = await call('PUT', '/api/config/server-properties', {
    values: { 'max-players': '42' },
  });
  assert.equal(result.status, 200);
  assert.ok(result.body.backupPath);

  const content = fs.readFileSync(path.join(root, 'server.properties'), 'utf8');
  assert.ok(content.includes('max-players=42'));
});

test('rejects a configuration save with an unknown field type', async () => {
  const result = await call('PUT', '/api/config/server-properties', {
    values: { 'max-players': 'not-a-number' },
  });
  assert.equal(result.status, 400);
  assert.match(result.body.message, /must be a number/);
});

test('lists backups and reports retention', async () => {
  const result = await call('GET', '/api/backups');
  assert.equal(result.status, 200);
  assert.ok(Array.isArray(result.body.backups));
  assert.equal(typeof result.body.retentionDays, 'number');
});

test('lists scheduled tasks', async () => {
  const result = await call('GET', '/api/tasks');
  assert.equal(result.status, 200);
  assert.ok(Array.isArray(result.body.tasks));
});

test('creates and deletes a scheduled task', async () => {
  const created = await call('POST', '/api/tasks', {
    name: 'Nightly backup',
    type: 'backup',
    schedule: '0 3 * * *',
    timezone: 'UTC',
  });
  assert.equal(created.status, 200);
  assert.equal(created.body.type, 'backup');
  assert.ok(created.body.nextRunAt);

  const removed = await call('DELETE', `/api/tasks/${created.body.id}`);
  assert.equal(removed.status, 200);
});

test('rejects a scheduled task with an invalid cron expression', async () => {
  const result = await call('POST', '/api/tasks', {
    name: 'Broken',
    type: 'backup',
    schedule: 'not a cron',
  });
  assert.equal(result.status, 500);
});

test('records an audit entry for a privileged action', async () => {
  const result = await call('GET', '/api/audit?pageSize=10');
  assert.equal(result.status, 200);
  assert.ok(result.body.total > 0);
  assert.ok(result.body.items.some((entry: { action: string }) => entry.action === 'auth.login'));
});

test('creates a user with a role', async () => {
  const result = await call('POST', '/api/permissions/users', {
    username: 'mod1',
    password: 'another-long-test-password',
    role: 'moderator',
  });
  assert.equal(result.status, 201);

  const list = await call('GET', '/api/permissions/users');
  assert.ok(list.body.users.some((user: { username: string }) => user.username === 'mod1'));
});

test('refuses a short password when creating a user', async () => {
  const result = await call('POST', '/api/permissions/users', {
    username: 'mod2',
    password: 'short',
    role: 'moderator',
  });
  assert.equal(result.status, 400);
});

test('rate limits repeated login attempts', async () => {
  const saved = cookie;
  cookie = '';
  let limited = false;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const result = await call('POST', '/api/auth/login', {
      username: 'owner',
      password: 'definitely-wrong-password',
    });
    if (result.status === 429) {
      limited = true;
      break;
    }
  }
  cookie = saved;
  assert.equal(limited, true);
});

test('reports network information', async () => {
  const result = await call('GET', '/api/network');
  assert.equal(result.status, 200);
  assert.ok(result.body.minecraft);
  assert.equal(typeof result.body.minecraft.port, 'number');
});
