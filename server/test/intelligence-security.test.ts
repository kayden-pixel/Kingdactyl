import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { io } from 'socket.io-client';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db.js';
import { hashPassword } from '../src/auth/password.js';
import { KingDactylServer } from '../src/server.js';

test('sockets enforce command permission, origin and session revocation; AI tools require approval', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kd-intelligence-'));
  process.env.KINGDACTYL_DATA_DIR = path.join(root, 'data');
  process.env.KINGDACTYL_SERVER_DIR = path.join(root, 'mc');
  process.env.KINGDACTYL_PORT = '0';
  process.env.KINGDACTYL_HOST = '127.0.0.1';
  process.env.KINGDACTYL_SESSION_SECRET = 'test-secret-that-is-not-production';
  process.env.KINGDACTYL_AI_ENABLED = '1';
  fs.mkdirSync(path.join(root, 'mc'));
  const config = loadConfig(),
    db = openDatabase(config.databaseFile),
    server = new KingDactylServer(config, db);
  const password = await hashPassword('test-password-at-least-twelve');
  for (const role of ['owner', 'ceo'])
    db.prepare('INSERT INTO users(username,password_hash,role,created_at) VALUES(?,?,?,?)').run(
      role,
      password,
      role,
      new Date().toISOString(),
    );
  await server.start();
  const internals = server as unknown as {
    httpServer: { address: () => { port: number } };
    controller: { sendCommand: (s: string) => void; start: () => Promise<void> };
  };
  const base = `http://127.0.0.1:${internals.httpServer.address().port}`;
  let called = 0;
  internals.controller.sendCommand = () => {
    called++;
  };
  internals.controller.start = async () => {
    called++;
  };
  async function login(name: string) {
    const r = await fetch(base + '/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: name, password: 'test-password-at-least-twelve' }),
    });
    assert.equal(r.status, 200);
    return r.headers.get('set-cookie')!.split(';')[0]!;
  }
  const owner = await login('owner'),
    ceo = await login('ceo');
  const clients: ReturnType<typeof io>[] = [];
  async function connect(cookie: string, origin?: string) {
    const socket = io(base, {
      transports: ['websocket'],
      extraHeaders: { Cookie: cookie, ...(origin ? { Origin: origin } : {}) },
      reconnection: false,
    });
    clients.push(socket);
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(Error('socket timeout')), 3000);
      socket.once('connect', () => {
        clearTimeout(t);
        resolve();
      });
      socket.once('connect_error', (e) => {
        clearTimeout(t);
        reject(e);
      });
    });
    return socket;
  }
  const delay = () => new Promise((r) => setTimeout(r, 120));
  try {
    const viewer = await connect(ceo);
    assert.equal(
      (
        await fetch(base + '/api/ai/tools/status', {
          method: 'POST',
          headers: {
            Cookie: owner,
            Origin: 'https://evil.example',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ mode: 'Control' }),
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await fetch(base + '/api/ai/tools/status', {
          method: 'POST',
          headers: { Cookie: owner, Origin: base, 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: 'Control' }),
        })
      ).status,
      200,
    );
    fs.mkdirSync(path.join(config.dataDir, 'brand'), { recursive: true });
    fs.writeFileSync(
      path.join(config.dataDir, 'brand', 'logo.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    );
    const logo = await fetch(base + '/api/brand/logo/logo.svg');
    assert.equal(logo.status, 200);
    assert.match(logo.headers.get('content-security-policy') ?? '', /sandbox/);
    viewer.emit('console:command', { command: 'op attacker' });
    await delay();
    assert.equal(called, 0);
    const admin = await connect(owner);
    admin.emit('console:command', { command: 'list' });
    await delay();
    assert.equal(called, 1);
    await assert.rejects(connect(owner, 'https://evil.example'));
    const call = (cookie: string, action: string, body: unknown) =>
      fetch(base + '/api/ai/tools/' + action, {
        method: 'POST',
        headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    assert.equal((await call(ceo, 'start', { mode: 'Control' })).status, 403);
    assert.equal((await call(owner, 'start', { mode: 'Deep Research' })).status, 403);
    assert.equal((await call(owner, 'shell', { mode: 'Control' })).status, 404);
    const preview = (await (await call(owner, 'start', { mode: 'Control' })).json()) as {
      approval: string;
    };
    assert.equal(called, 1);
    assert.equal(
      (await call(owner, 'start', { mode: 'Control', approval: preview.approval })).status,
      200,
    );
    assert.equal(called, 2);
    const r = await fetch(base + '/api/ai/config', {
      method: 'PUT',
      headers: { Cookie: owner, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: 'openai',
        key: 'private-test-key-should-be-encrypted',
        model: 'test-model',
      }),
    });
    assert.equal(r.status, 200);
    assert.ok(
      !JSON.stringify(db.prepare('SELECT * FROM ai_credentials').all()).includes(
        'private-test-key',
      ),
    );
    const configResponse = await fetch(base + '/api/ai/config', { headers: { Cookie: owner } });
    assert.ok(!(await configResponse.text()).includes('private-test-key'));
    assert.ok(
      !JSON.stringify(db.prepare('SELECT * FROM ai_provider_profiles').all()).includes(
        'private-test-key',
      ),
    );
    const otherStatus = (await (
      await fetch(base + '/api/ai/status', { headers: { Cookie: ceo } })
    ).json()) as { profiles: unknown[] };
    assert.deepEqual(otherStatus.profiles, []);
    assert.equal(
      (
        await fetch(base + '/api/ai/config', {
          method: 'PUT',
          headers: { Cookie: owner, 'Content-Type': 'application/json' },
          body: JSON.stringify({ provider: 'gemini', key: '', model: 'not-configured' }),
        })
      ).status,
      200,
    );
    const providerStatus = (await (
      await fetch(base + '/api/ai/status', { headers: { Cookie: owner } })
    ).json()) as {
      configured: boolean;
      defaultProvider: string;
      profiles: { provider: string; configured: boolean }[];
    };
    assert.equal(providerStatus.defaultProvider, 'gemini');
    assert.equal(providerStatus.profiles.find((p) => p.provider === 'gemini')?.configured, false);
    assert.equal(providerStatus.profiles.find((p) => p.provider === 'openai')?.configured, true);
    const missingProfile = await fetch(base + '/api/ai/chat', {
      method: 'POST',
      headers: { Cookie: owner, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: 'unconfigured',
        model: 'test',
        mode: 'Control',
        message: 'Minecraft',
        conversation: 'test',
      }),
    });
    assert.equal(missingProfile.status, 400);
    assert.equal(
      (await call(owner, 'status', { mode: 'Control', command: 'arbitrary' })).status,
      400,
    );
    assert.equal(
      (await fetch(base + '/api/ai/status', { headers: { Cookie: owner } })).status,
      200,
    );
    assert.equal((await fetch(base + '/api/errors')).status, 401);
    db.prepare('UPDATE sessions SET revoked_at=?').run(new Date().toISOString());
    admin.emit('console:command', { command: 'op attacker' });
    await delay();
    assert.equal(called, 2);
    assert.equal(admin.connected, false);
  } finally {
    clients.forEach((s) => s.close());
    await server.stop();
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
    delete process.env.KINGDACTYL_AI_ENABLED;
  }
});
