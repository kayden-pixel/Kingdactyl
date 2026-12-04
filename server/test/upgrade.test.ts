import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FileManager } from '../src/files/manager.js';
import { AppliedState } from '../src/minecraft/applied-state.js';
import type { Config } from '../src/config.js';

test('nested uploads refuse unconfirmed replacement and preserve backup on confirmed replacement', async t => {
 const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kd-upload-'));
 t.after(() => fs.rmSync(root, { recursive: true, force: true }));
 const files = new FileManager({ serverDir: root, dataDir: path.join(root, '_data'), backupDir: path.join(root, '_data/backups') } as Config);
 await files.saveUpload('nested/folder/file.txt', Buffer.from('original'));
 await assert.rejects(() => files.saveUpload('nested/folder/file.txt', Buffer.from('replacement')), /Confirm replacement/);
 assert.equal(fs.readFileSync(path.join(root, 'nested/folder/file.txt'), 'utf8'), 'original');
 await files.saveUpload('nested/folder/file.txt', Buffer.from('replacement'), true);
 assert.equal(fs.readFileSync(path.join(root, 'nested/folder/file.txt'), 'utf8'), 'replacement');
 assert.ok(fs.existsSync(path.join(root, '_data')));
 await assert.rejects(() => files.saveUpload('../escape.txt', Buffer.from('bad')), /outside/);
});
test('rename and move refuse occupied targets without losing either file', async t => {
 const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kd-move-'));
 t.after(() => fs.rmSync(root, { recursive: true, force: true }));
 const files = new FileManager({ serverDir: root } as Config);
 fs.writeFileSync(path.join(root, 'a.txt'), 'a'); fs.writeFileSync(path.join(root, 'b.txt'), 'b');
 await assert.rejects(() => files.rename('a.txt', 'b.txt'), /already exists/);
 await assert.rejects(() => files.move('a.txt', 'b.txt'), /already exists/);
 assert.equal(fs.readFileSync(path.join(root, 'a.txt'), 'utf8'), 'a');
 assert.equal(fs.readFileSync(path.join(root, 'b.txt'), 'utf8'), 'b');
});
test('restart state clears only startup hashes from a verified successful boot and survives panel reload', t => {
 const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kd-applied-'));
 t.after(() => fs.rmSync(root, { recursive: true, force: true }));
 const file = path.join(root, 'applied.json');
 fs.writeFileSync(path.join(root, 'server.properties'), 'max-players=20');
 const tracker = new AppliedState(root, file);
 tracker.begin(['server.properties']); tracker.verifiedOnline();
 assert.equal(tracker.changed('server.properties'), false);
 fs.writeFileSync(path.join(root, 'server.properties'), 'max-players=30');
 assert.equal(tracker.changed('server.properties'), true);
 tracker.begin(['server.properties']);
 assert.equal(tracker.changed('server.properties'), true);
 fs.writeFileSync(path.join(root, 'server.properties'), 'max-players=40');
 tracker.verifiedOnline();
 assert.equal(tracker.changed('server.properties'), true, 'edits during startup remain pending');
 tracker.begin(['server.properties']); tracker.verifiedOnline();
 assert.equal(new AppliedState(root, file).changed('server.properties'), false);
});

test('saving one file does not mark untouched files pending before first verified startup', t => {
 const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kd-first-'));
 t.after(() => fs.rmSync(root, { recursive: true, force: true }));
 fs.writeFileSync(path.join(root, 'a'), 'a'); fs.writeFileSync(path.join(root, 'b'), 'b');
 const tracker = new AppliedState(root, path.join(root, 'state.json'));
 tracker.beforeChange('a'); fs.writeFileSync(path.join(root, 'a'), 'changed');
 assert.equal(tracker.changed('a'), true); assert.equal(tracker.changed('b'), false);
});
