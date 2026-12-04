import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CurseForgeClient, CURSEFORGE_BUKKIT_CLASSES } from '../src/plugins/curseforge.js';
import { ModrinthClient, BUKKIT_LOADERS, verifyChecksums } from '../src/plugins/modrinth.js';
import { toNumber, toStringArray, toText, toTextOrNull } from '../src/plugins/normalize.js';

/**
 * Builds a fetch stub that always answers with the given payload and records
 * the requested URLs.
 */
function stubFetch(payload: unknown, calls: string[] = []): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return {
      ok: true,
      status: 200,
      json: async () => payload,
      arrayBuffer: async () => new ArrayBuffer(0),
    } as unknown as Response;
  }) as unknown as typeof fetch;
}

test('normalises missing and malformed provider fields', () => {
  assert.deepEqual(toStringArray(undefined), []);
  assert.deepEqual(toStringArray(null), []);
  assert.deepEqual(toStringArray('1.21.4'), []);
  assert.deepEqual(toStringArray(['1.21.4', '', 'paper']), ['1.21.4', 'paper']);
  assert.deepEqual(toStringArray([1, 'paper']), ['1', 'paper']);
  assert.equal(toNumber('42'), 42);
  assert.equal(toNumber('abc'), 0);
  assert.equal(toNumber(undefined, 7), 7);
  assert.equal(toText(12), '12');
  assert.equal(toText(undefined, 'fallback'), 'fallback');
  assert.equal(toTextOrNull('  '), null);
  assert.equal(toTextOrNull('ok'), 'ok');
});

test('Modrinth search results without game_versions still expose an array', async () => {
  const calls: string[] = [];
  const client = new ModrinthClient('KingDactyl/test', stubFetch(
    {
      hits: [
        {
          project_id: 'abc123',
          slug: 'luckperms',
          title: 'LuckPerms',
          // Modrinth omits game_versions on some hits.
          categories: ['bukkit'],
          loaders: ['paper'],
          downloads: 1234,
        },
      ],
      total_hits: 1,
    },
    calls,
  ));

  const result = await client.search({ query: 'luck' });
  assert.equal(result.total, 1);
  assert.equal(result.projects.length, 1);

  const project = result.projects[0]!;
  assert.deepEqual(project.gameVersions, []);
  assert.deepEqual(project.categories, ['bukkit']);
  assert.deepEqual(project.loaders, ['paper']);
  assert.equal(project.downloads, 1234);
  assert.equal(project.slug, 'luckperms');
  assert.equal(project.iconUrl, null);
});

test('Modrinth search pins the plugin project type and Bukkit loaders', async () => {
  const calls: string[] = [];
  const client = new ModrinthClient('KingDactyl/test', stubFetch({ hits: [], total_hits: 0 }, calls));

  await client.search({ query: 'vault', gameVersion: '1.21.4', loader: 'paper' });

  const url = calls[0]!;
  assert.ok(url.includes('project_type%3Aplugin'), 'search must pin project_type:plugin');
  assert.ok(url.includes('versions%3A1.21.4'), 'search must forward the version filter');
  for (const loader of BUKKIT_LOADERS) {
    assert.ok(
      url.includes(`categories%3A${loader}`),
      `search must include the ${loader} loader facet`,
    );
  }
  assert.ok(!url.includes('project_type%3Amod'), 'search must never request mods');
});

test('Modrinth versions are normalised when fields are missing', async () => {
  const client = new ModrinthClient('KingDactyl/test', stubFetch([
    {
      id: 'v1',
      project_id: 'abc123',
      name: '1.0.0',
      version_number: '1.0.0',
      // No game_versions, no loaders, no files.
    },
  ]));

  const versions = await client.versions('abc123');
  assert.equal(versions.length, 1);
  const version = versions[0]!;
  assert.deepEqual(version.gameVersions, []);
  assert.deepEqual(version.loaders, []);
  assert.deepEqual(version.dependencies, []);
  assert.equal(version.size, 0);
  assert.equal(version.downloadUrl, null);
  assert.ok(version.fileName.endsWith('.jar'));
});

test('CurseForge projects without gameVersions still expose an array', async () => {
  const calls: string[] = [];
  const client = new CurseForgeClient('key', stubFetch(
    {
      data: [
        {
          id: 12345,
          name: 'EssentialsX',
          slug: 'essentialsx',
          summary: 'Essentials for Bukkit',
          authors: [{ name: 'Essentials Team' }],
          categories: [{ id: 1, slug: 'bukkit', name: 'Bukkit' }],
          downloadCount: 500,
          classId: CURSEFORGE_BUKKIT_CLASSES.Paper,
        },
      ],
      pagination: { totalCount: 1 },
    },
    calls,
  ));

  const result = await client.search({ query: 'essentials' });
  const project = result.projects[0]!;
  assert.deepEqual(project.gameVersions, []);
  assert.deepEqual(project.categories, ['Bukkit']);
  assert.equal(project.author, 'Essentials Team');
  assert.deepEqual(project.loaders, ['paper']);
  assert.ok(calls[0]!.includes('classId=7'), 'CurseForge search must filter to the Paper class');
});

test('CurseForge files are normalised when hashes and versions are missing', async () => {
  const client = new CurseForgeClient('key', stubFetch({ data: [{ id: 99 }] }));
  const files = await client.files(12345);
  const file = files[0]!;
  assert.deepEqual(file.gameVersions, []);
  assert.equal(file.sha1, null);
  assert.equal(file.md5, null);
  assert.equal(file.size, 0);
  assert.equal(file.downloadUrl, null);
});

test('checksum verification rejects a mismatched artifact', () => {
  const buffer = Buffer.from('kingdactyl');
  assert.throws(
    () => verifyChecksums(buffer, { sha512: 'deadbeef' }),
    /Checksum verification failed/,
  );
});
