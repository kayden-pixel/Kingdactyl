import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MinecraftController } from '../src/minecraft/controller.js';
import type { Config } from '../src/config.js';

test('server lock prevents a second controller and failed startup releases only its own lock', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kd-lock-'));
  const config = { serverDir: root, jarName: 'missing.jar' } as Config;
  const first = new MinecraftController({ config }),
    second = new MinecraftController({ config });
  const lock = path.join(root, '.kingdactyl-process.lock');
  try {
    fs.writeFileSync(lock, 'other-controller');
    await assert.rejects(first.start(), /locked/);
    assert.equal(fs.readFileSync(lock, 'utf8'), 'other-controller');
    fs.unlinkSync(lock);
    const pending = first.start();
    await assert.rejects(second.start(), /locked/);
    await assert.rejects(pending, /jar not found/);
    assert.equal(fs.existsSync(lock), false);
    await assert.rejects(first.start(), /jar not found/);
    assert.equal(fs.existsSync(lock), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
