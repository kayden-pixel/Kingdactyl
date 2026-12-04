import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { ConfigEditor, applyProperties } from '../src/config/editor.js';
import { openDatabase } from '../src/db.js';

/** Builds a config object pointing at a temporary server directory. */
async function makeEditor() {
  const root = await mkdtemp(path.join(tmpdir(), 'kd-config-'));
  const serverDir = path.join(root, 'server');
  await mkdir(serverDir, { recursive: true });

  const db = openDatabase(path.join(root, 'panel.db'));
  const config = {
    serverDir,
    dataDir: path.join(root, 'data'),
    timezone: 'UTC',
  } as never;

  return { editor: new ConfigEditor(config, db), serverDir, db };
}

test('a YAML save keeps comments and untouched values', async () => {
  const { editor, serverDir } = await makeEditor();
  const file = path.join(serverDir, 'spigot.yml');
  const original = [
    '# A comment at the top',
    'settings:',
    '  moved-too-quickly-multiplier: 10.0',
    '  nested:',
    '    max: 2048.0',
    '    exp: -1.0',
    '  other: value',
  ].join('\n');
  await writeFile(file, original, 'utf8');

  await editor.save(
    {
      id: 'spigot',
      path: 'spigot.yml',
      label: 'Spigot',
      format: 'yaml',
      restartRequired: true,
    },
    { 'settings.nested.max': '4096' },
    'owner',
  );

  const updated = await readFile(file, 'utf8');
  assert.ok(updated.includes('# A comment at the top'), 'the comment should survive');
  assert.ok(updated.includes('moved-too-quickly-multiplier: 10.0'), 'the float should survive');
  assert.ok(updated.includes('exp: -1.0'), 'the untouched float should survive');
  assert.ok(updated.includes('max: 4096'), 'the edited value should be written');
  assert.ok(updated.includes('other: value'), 'untouched keys should survive');
});

test('a YAML save does not change values that are already correct', async () => {
  const { editor, serverDir } = await makeEditor();
  const file = path.join(serverDir, 'paper-global.yml');
  const original = ['# keep me', 'chunk-loading: {', '  auto-save-interval: 600', '}'].join('\n');
  await writeFile(file, original, 'utf8');

  const result = await editor.save(
    {
      id: 'paper-global',
      path: 'paper-global.yml',
      label: 'Paper',
      format: 'yaml',
      restartRequired: true,
    },
    { 'chunk-loading.auto-save-interval': '600' },
    'owner',
  );

  assert.equal(result.changed, false);
  assert.equal(await readFile(file, 'utf8'), original, 'nothing should change');
  assert.equal(result.backupPath, '', 'no backup is written when nothing changed');
});

test('a YAML save keeps the document valid', async () => {
  const { editor, serverDir } = await makeEditor();
  const file = path.join(serverDir, 'bukkit.yml');
  await writeFile(file, 'settings:\n  allow-end: true\n', 'utf8');

  await editor.save(
    {
      id: 'bukkit',
      path: 'bukkit.yml',
      label: 'Bukkit',
      format: 'yaml',
      restartRequired: true,
    },
    { 'settings.allow-end': 'false' },
    'owner',
  );

  const parsed = YAML.parse(await readFile(file, 'utf8')) as { settings: { 'allow-end': boolean } };
  assert.equal(parsed.settings['allow-end'], false);
});

test('a properties save keeps comments and untouched lines', async () => {
  const { editor, serverDir } = await makeEditor();
  const file = path.join(serverDir, 'server.properties');
  const original = [
    '#Minecraft server properties',
    'server-port=24706',
    'max-players=50',
    'motd=A Minecraft Server',
  ].join('\n');
  await writeFile(file, original, 'utf8');

  await editor.save(
    {
      id: 'server-properties',
      path: 'server.properties',
      label: 'Server Properties',
      format: 'properties',
      restartRequired: false,
    },
    { 'max-players': '60' },
    'owner',
  );

  const updated = await readFile(file, 'utf8');
  assert.ok(updated.includes('#Minecraft server properties'), 'the comment should survive');
  assert.ok(updated.includes('server-port=24706'), 'untouched lines should survive');
  assert.ok(updated.includes('max-players=60'), 'the edited value should be written');
});

test('a properties save keeps a trailing comment on a changed line', () => {
  const original = 'motd=A Minecraft Server # the greeting\nmax-players=50\n';
  const updated = applyProperties(original, { motd: 'Hello' });
  assert.ok(updated.includes('# the greeting'), 'the trailing comment should survive');
  assert.ok(updated.includes('motd=Hello'));
});

test('a properties save leaves an unchanged line exactly as it was', () => {
  const original = '  motd  =A Minecraft Server\n';
  const updated = applyProperties(original, { motd: 'A Minecraft Server' });
  assert.equal(updated, original);
});

test('an invalid YAML file is refused instead of being overwritten', async () => {
  const { editor, serverDir } = await makeEditor();
  const file = path.join(serverDir, 'broken.yml');
  await writeFile(file, 'a: [1, 2\nb: }{\n', 'utf8');

  await assert.rejects(
    () =>
      editor.save(
        {
          id: 'broken',
          path: 'broken.yml',
          label: 'Broken',
          format: 'yaml',
          restartRequired: false,
        },
        { a: '9' },
        'owner',
      ),
    /not valid YAML/,
  );

  assert.equal(await readFile(file, 'utf8'), 'a: [1, 2\nb: }{\n', 'the file should be untouched');
});

test('an unchanged list is not written back as a plain value', async () => {
  const { editor, serverDir } = await makeEditor();
  const file = path.join(serverDir, 'paper-global.yml');
  const original = [
    '# a comment',
    'anticheat:',
    '  obfuscation:',
    '    items:',
    '      all-models:',
    '        also-obfuscate: []',
    '        dont-obfuscate:',
    '        - minecraft:lodestone_tracker',
    '',
  ].join('\n');
  await writeFile(file, original, 'utf8');

  // These are exactly the values the editor shows for the two lists.
  const result = await editor.save(
    {
      id: 'paper-global',
      path: 'paper-global.yml',
      label: 'Paper',
      format: 'yaml',
      restartRequired: true,
    },
    {
      'anticheat.obfuscation.items.all-models.also-obfuscate': '',
      'anticheat.obfuscation.items.all-models.dont-obfuscate': 'minecraft:lodestone_tracker',
    },
    'owner',
  );

  assert.equal(result.changed, false, 'an unchanged list must not count as a change');
  assert.equal(await readFile(file, 'utf8'), original, 'the file must not be rewritten');
});

test('a list that really changes stays a list', async () => {
  const { editor, serverDir } = await makeEditor();
  const file = path.join(serverDir, 'paper-global.yml');
  await writeFile(file, 'lists:\n  items:\n    - one\n    - two\n', 'utf8');

  await editor.save(
    {
      id: 'paper-global',
      path: 'paper-global.yml',
      label: 'Paper',
      format: 'yaml',
      restartRequired: true,
    },
    { 'lists.items': 'one, three' },
    'owner',
  );

  const parsed = YAML.parse(await readFile(file, 'utf8')) as { lists: { items: string[] } };
  assert.deepEqual(parsed.lists.items, ['one', 'three'], 'the value must stay a list');
});

test('a quoted string stays a string', async () => {
  const { editor, serverDir } = await makeEditor();
  const file = path.join(serverDir, 'paper-global.yml');
  await writeFile(file, 'text:\n  value: "true"\n', 'utf8');

  await editor.save(
    {
      id: 'paper-global',
      path: 'paper-global.yml',
      label: 'Paper',
      format: 'yaml',
      restartRequired: true,
    },
    { 'text.value': 'true' },
    'owner',
  );

  const parsed = YAML.parse(await readFile(file, 'utf8')) as { text: { value: unknown } };
  assert.equal(typeof parsed.text.value, 'string', 'a quoted string must not become a boolean');
});
