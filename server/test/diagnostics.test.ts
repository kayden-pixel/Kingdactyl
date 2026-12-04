import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ErrorStore, escapeHtml, redact, report } from '../src/diagnostics/errors.js';
test('diagnostics deduplicate repeated errors, capture stack frames and redact exports', () => {
  const db = new DatabaseSync(':memory:');
  const store = new ErrorStore(db);
  const at = Date.now();
  store.ingest({
    seq: 1,
    at,
    stream: 'stderr',
    text: '[ERROR] java.lang.IllegalStateException token=topsecret at 10.0.0.1',
  });
  store.ingest({
    seq: 2,
    at: at + 1,
    stream: 'stderr',
    text: ' at example.Plugin.run(Plugin.java:42)',
  });
  assert.match(store.list()[0]!.trace, /Plugin.run/);
  store.ingest({
    seq: 3,
    at: at + 2,
    stream: 'stderr',
    text: '[ERROR] java.lang.IllegalStateException token=topsecret at 10.0.0.1',
  });
  assert.equal(store.list().length, 1);
  assert.equal(store.list()[0]!.count, 2);
  assert.equal(store.unread(1), 1);
  store.read(1);
  assert.equal(store.unread(2), 1);
  const diagnostic = store.list()[0]!;
  assert.ok(!JSON.stringify(diagnostic).includes('topsecret'));
  assert.ok(!diagnostic.trace.includes('10.0.0.1'));
  const html = report({ ...diagnostic, title: '<script>alert(1)</script>' }, {});
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;'));
  store.resolve(diagnostic.id);
  assert.equal(store.list()[0]!.resolved, 1);
  db.close();
});
test('diagnostics enforce count and trace limits', () => {
  const db = new DatabaseSync(':memory:');
  const store = new ErrorStore(db);
  for (let i = 0; i < 600; i++)
    store.ingest({
      seq: i,
      at: Date.now(),
      stream: 'stderr',
      text: 'ERROR ' + String.fromCodePoint(1000 + i),
    });
  assert.equal(store.list().length, 500);
  db.close();
});
test('HTML escaping and bearer/password redaction are inert', () => {
  assert.equal(escapeHtml('<img onerror="bad">'), '&lt;img onerror=&quot;bad&quot;&gt;');
  assert.ok(!redact('Authorization: Bearer abcdef password=secret').includes('abcdef'));
});

test('diagnostics snapshot observed runtime and plugin versions without inventing missing values', () => {
  const db = new DatabaseSync(':memory:');
  const store = new ErrorStore(db);
  let seq = 0;
  for (const text of [
    'Running Java 25.0.1',
    'Starting minecraft server version 26.3',
    'Enabling ExamplePlugin v1.2.3',
    '[ERROR] Error occurred while enabling ExamplePlugin v1.2.3',
  ])
    store.ingest({ seq: seq++, at: Date.now(), stream: 'stdout', text });
  const item = store.list()[0]!;
  const environment = JSON.parse(item.environment!);
  assert.equal(environment.java, '25.0.1');
  assert.equal(environment.minecraft, '26.3');
  assert.equal(environment.pluginVersion, '1.2.3');
  assert.match(report(item, {}), /1\.2\.3/);
  db.close();
});
