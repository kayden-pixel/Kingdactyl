import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/db.js';
import { DiscordBridge } from '../src/integrations/discord.js';
import type { Config } from '../src/config.js';

test('Discord credentials are encrypted and bridge requests require private authentication', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kd-discord-'));
  const db = openDatabase(path.join(root, 'panel.db'));
  const bridge = new DiscordBridge(
    db,
    { sessionSecret: 'isolated-test-secret' } as Config,
    () => {},
  );
  bridge.start = async () => {}; // No real Discord login or paid/provider requests.
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (req.headers['x-test-owner'] === 'yes')
      req.authUser = { id: 1, username: 'owner', isOwner: true } as never;
    next();
  });
  app.use(bridge.router);
  const listener = app.listen(0, '127.0.0.1');
  await new Promise<void>((r) => listener.once('listening', r));
  const base = `http://127.0.0.1:${(listener.address() as { port: number }).port}`;
  const owner = { 'x-test-owner': 'yes', 'Content-Type': 'application/json' };
  const secret = 'bridge-private-test-'.repeat(3);
  const config = {
    token: 'bot-test-secret',
    bridgeToken: secret,
    guild: '123456789012345678',
    channel: '123456789012345679',
    moderation: true,
    timeouts: false,
    blockedWords: 'blocked',
    exemptRoles: '',
  };
  try {
    assert.equal((await fetch(base + '/discord/config')).status, 401);
    assert.equal((await fetch(base + '/bridge/messages')).status, 401);
    assert.equal(
      (
        await fetch(base + '/discord/config', {
          method: 'PUT',
          headers: owner,
          body: JSON.stringify(config),
        })
      ).status,
      200,
    );
    const stored = JSON.stringify(db.prepare('SELECT * FROM discord_configuration').all());
    assert.ok(!stored.includes(secret));
    assert.ok(!stored.includes(config.token));
    const safe = await (await fetch(base + '/discord/config', { headers: owner })).text();
    assert.ok(!safe.includes(secret));
    assert.ok(!safe.includes(config.token));
    assert.equal(
      (await fetch(base + '/bridge/messages', { headers: { Authorization: 'Bearer incorrect' } }))
        .status,
      401,
    );
    assert.equal(
      (await fetch(base + '/bridge/messages', { headers: { Authorization: 'Bearer ' + secret } }))
        .status,
      200,
    );
    const event = (body: unknown) =>
      fetch(base + '/bridge/events', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    assert.equal((await event({ protocol: 999, id: 'one', type: 'chat' })).status, 400);
    assert.equal((await event({ protocol: 1, id: 'one', type: 'shell' })).status, 400);
    assert.equal(
      (await event({ protocol: 1, id: 'one', type: 'chat', text: 'hello' })).status,
      503,
    ); // Offline bot tells the plugin to retry.
    let sends = 0;
    (bridge as unknown as { send: () => Promise<void> }).send = async () => {
      sends++;
      await new Promise((r) => setTimeout(r, 20));
    };
    const payload = { protocol: 1, id: 'two', type: 'chat', text: 'hello' };
    const results = await Promise.all([event(payload), event(payload)]);
    assert.ok(results.some((r) => r.status === 200));
    assert.equal(sends, 1);
    assert.equal((await event(payload)).status, 200);
    assert.equal(sends, 1);
    assert.equal(
      (
        await fetch(base + '/discord/config', {
          method: 'PUT',
          headers: owner,
          body: JSON.stringify({ ...config, token: '', bridgeToken: '' }),
        })
      ).status,
      200,
    );
    assert.equal(
      (await fetch(base + '/bridge/messages', { headers: { Authorization: 'Bearer ' + secret } }))
        .status,
      200,
    );
    await fetch(base + '/discord/config', { method: 'DELETE', headers: owner });
    assert.equal(
      (await fetch(base + '/bridge/messages', { headers: { Authorization: 'Bearer ' + secret } }))
        .status,
      401,
    );
  } finally {
    bridge.stop();
    await new Promise<void>((r) => listener.close(() => r()));
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
