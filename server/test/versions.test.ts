import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BASELINE_GAME_VERSIONS, compareGameVersions, compareVersionNumbers } from '../src/plugins/versions.js';
import { pickNewest } from '../src/plugins/manager.js';
import type { PluginVersion } from '../src/contract.js';

/** Builds a plugin version for the tests. */
function version(id: string, versionNumber: string, gameVersions: string[]): PluginVersion {
  return {
    id,
    projectId: 'project',
    versionNumber,
    name: versionNumber,
    downloadUrl: null,
    fileName: `${id}.jar`,
    size: 1,
    sha512: null,
    sha1: null,
    md5: null,
    gameVersions,
    loaders: ['paper'],
    publishedAt: '2026-01-01T00:00:00.000Z',
    dependencies: [],
  };
}

/**
 * Compares two Minecraft versions.
 *
 * The comparison has to follow Minecraft's own ordering: "26.3" is newer
 * than "1.21.11" and "26.1.2" is newer than "26.1".
 */
test('orders Minecraft versions numerically, not alphabetically', () => {
  assert.ok(compareGameVersions('26.3', '1.21.11') > 0);
  assert.ok(compareGameVersions('1.21.11', '26.3') < 0);
  assert.ok(compareGameVersions('26.1.2', '26.1') > 0);
  assert.ok(compareGameVersions('1.20.6', '1.20.10') < 0);
  assert.equal(compareGameVersions('1.21.4', '1.21.4'), 0);
});

test('the baseline list starts at 1.18 and ends with the current release', () => {
  assert.equal(BASELINE_GAME_VERSIONS[0], '1.18');
  assert.equal(BASELINE_GAME_VERSIONS[BASELINE_GAME_VERSIONS.length - 1], '26.3');
  assert.ok(BASELINE_GAME_VERSIONS.includes('1.21.4'));
  assert.ok(BASELINE_GAME_VERSIONS.includes('26.1.1'));
});

test('the baseline list is sorted from oldest to newest', () => {
  for (let index = 1; index < BASELINE_GAME_VERSIONS.length; index += 1) {
    const previous = BASELINE_GAME_VERSIONS[index - 1]!;
    const current = BASELINE_GAME_VERSIONS[index]!;
    assert.ok(
      compareGameVersions(previous, current) < 0,
      `${previous} should be older than ${current}`,
    );
  }
});

test('compares plugin version numbers numerically', () => {
  assert.ok(compareVersionNumbers('1.10.0', '1.9.0') > 0);
  assert.ok(compareVersionNumbers('2.0.0', '1.9.9') > 0);
  assert.ok(compareVersionNumbers('1.0.0', '1.0.0') === 0);
});

test('the newest version is the one that supports the newest Minecraft version', () => {
  const versions = [
    // Published last, but an old release.
    version('a', '1.1.2', ['1.21.1']),
    // The release that supports the current Minecraft version.
    version('b', '2.0.0', ['26.3', '26.2']),
  ];

  const newest = pickNewest(versions);
  assert.equal(newest?.id, 'b');
  assert.equal(newest?.versionNumber, '2.0.0');
});

test('the newest version breaks a tie on the version number', () => {
  const versions = [
    version('a', '1.9.0', ['26.3']),
    version('b', '1.10.0', ['26.3']),
  ];
  assert.equal(pickNewest(versions)?.id, 'b');
});

test('no versions means no newest version', () => {
  assert.equal(pickNewest([]), undefined);
});
