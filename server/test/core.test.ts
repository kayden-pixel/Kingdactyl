import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cronMatches, nextRun, parseCron } from '../src/scheduler/scheduler.js';
import { parseTps, parseMspt } from '../src/minecraft/monitor.js';
import { compareVersions } from '../src/plugins/manager.js';
import { validatePlayerName, sanitizeReason } from '../src/minecraft/players.js';
import { parsePlayerCount, parsePlayerList, parseServerVersion } from '../src/minecraft/console-parse.js';
import { hashPassword, verifyPassword } from '../src/auth/password.js';
import {
  roleHasPermission,
  canAssignRole,
  effectivePermissions,
  effectiveSections,
  roleHasPanelAccess,
} from '../src/auth/permissions.js';

test('parses a standard cron expression', () => {
  const fields = parseCron('0 6 * * *');
  assert.equal(fields.minutes.has(0), true);
  assert.equal(fields.hours.has(6), true);
  assert.equal(fields.daysOfMonth.size, 31);
  assert.equal(fields.months.size, 12);
  assert.equal(fields.daysOfWeek.size, 7);
});

test('parses steps, ranges and lists', () => {
  const fields = parseCron('*/15 9-17 1,15 * 1-5');
  assert.deepEqual([...fields.minutes].sort((a, b) => a - b), [0, 15, 30, 45]);
  assert.deepEqual([...fields.hours].sort((a, b) => a - b), [9, 10, 11, 12, 13, 14, 15, 16, 17]);
  assert.deepEqual([...fields.daysOfMonth].sort((a, b) => a - b), [1, 15]);
  assert.deepEqual([...fields.daysOfWeek].sort((a, b) => a - b), [1, 2, 3, 4, 5]);
});

test('rejects a cron expression with the wrong number of fields', () => {
  assert.throws(() => parseCron('0 6 * *'), /five fields/);
});

test('rejects a cron field outside its allowed range', () => {
  assert.throws(() => parseCron('99 6 * * *'), /outside the allowed range/);
});

test('matches the daily restart schedule at 06:00 only', () => {
  const expression = '0 6 * * *';
  assert.equal(cronMatches(expression, new Date(2026, 0, 1, 6, 0, 0)), true);
  assert.equal(cronMatches(expression, new Date(2026, 0, 1, 6, 1, 0)), false);
  assert.equal(cronMatches(expression, new Date(2026, 0, 1, 5, 59, 0)), false);
});

test('matches a twice-daily schedule', () => {
  const expression = '0 */12 * * *';
  assert.equal(cronMatches(expression, new Date(2026, 0, 1, 0, 0, 0)), true);
  assert.equal(cronMatches(expression, new Date(2026, 0, 1, 12, 0, 0)), true);
  assert.equal(cronMatches(expression, new Date(2026, 0, 1, 6, 0, 0)), false);
});

test('treats weekday 7 as Sunday', () => {
  const fields = parseCron('0 0 * * 7');
  assert.equal(fields.daysOfWeek.has(0), true);
});

test('computes the next run of the daily schedule in SAST', () => {
  const from = new Date('2026-01-01T00:00:00Z');
  const next = nextRun('0 6 * * *', from, 'Africa/Johannesburg');
  assert.ok(next);
  // 06:00 in Johannesburg is 04:00 UTC.
  assert.equal(next.toISOString(), '2026-01-01T04:00:00.000Z');
});

test('parses the TPS console reply', () => {
  const tps = parseTps('TPS from last 1m, 5m, 15m: 19.8, 19.9, 20.0');
  assert.deepEqual(tps, [19.8, 19.9, 20]);
});

test('returns null for a TPS reply that does not match', () => {
  assert.equal(parseTps('Unknown command'), null);
});

test('parses the MSPT console reply', () => {
  const mspt = parseMspt(
    'Server tick times (avg/min/max) from last 5s, 10s, 1m: 12.4/9.8/21.3, 12.9/9.5/28.7, 13.1/9.1/64.2',
  );
  // The panel shows the average of the last minute, like the 1 minute TPS.
  assert.equal(mspt, 13.1);
});

test('parses a TPS reply that Paper wrapped in colour codes', () => {
  const tps = parseTps(
    '[38;5;3mTPS from last 1m, 5m, 15m: [0m[38;5;10m20.0[0m, [38;5;10m19.9[0m, [38;5;10m19.8[0m',
  );
  assert.deepEqual(tps, [20, 19.9, 19.8]);
});

test('reads the player list without mistaking the reply for a player', () => {
  const reply =
    '[10:16:28 INFO]: System chat: There are 0 of a max of 20 players online: ';
  assert.deepEqual(parsePlayerList(reply), []);
  assert.equal(parsePlayerCount(reply), 0);
});

test('reads the online players from the list reply', () => {
  const reply = 'There are 2 of a max of 20 players online: Steve, Alex';
  assert.deepEqual(parsePlayerList(reply), ['Steve', 'Alex']);
  assert.equal(parsePlayerCount(reply), 2);
});

test('reads the versions the server printed while starting', () => {
  const info = parseServerVersion([
    '[bootstrap] Running Java 25 (OpenJDK 64-Bit Server VM 25.0.5.1+2-LTS; Eclipse Adoptium Temurin-25.0.5.1+2) on Linux 6.12.94 (amd64)',
    '[10:16:19 INFO]: Starting minecraft server version 26.3',
    '[10:16:19 INFO]: This server is running Paper version 26.3-264-main@26e0e63 (2026-11-28T12:56:16Z) (Implementing API version 26.3.build.264-stable)',
  ]);

  assert.equal(info.minecraftVersion, '26.3');
  assert.equal(info.software, 'Paper');
  assert.equal(info.versionName, '26.3-264-main@26e0e63');
  assert.equal(info.javaVersion, '25.0.5.1+2');
});

test('compares plugin version numbers numerically', () => {
  assert.ok(compareVersions('5.4.102', '5.4.99') > 0);
  assert.ok(compareVersions('1.0.0', '1.0.0') === 0);
  assert.ok(compareVersions('2.0', '10.0') < 0);
});

test('validates Minecraft player names', () => {
  assert.equal(validatePlayerName('Steve_1'), 'Steve_1');
  assert.throws(() => validatePlayerName('has space'));
  assert.throws(() => validatePlayerName('x'.repeat(17)));
  assert.throws(() => validatePlayerName('bad;name'));
});

test('strips newlines from a reason so it cannot inject a command', () => {
  const sanitized = sanitizeReason('behave\nop attacker');
  assert.equal(sanitized.includes('\n'), false);
  assert.equal(sanitized.includes('\r'), false);
});

test('hashes and verifies a password', async () => {
  const hash = await hashPassword('correct horse battery staple');
  assert.ok(hash.startsWith('scrypt$'));
  assert.equal(await verifyPassword('correct horse battery staple', hash), true);
  assert.equal(await verifyPassword('wrong password', hash), false);
});

test('produces a different hash for the same password', async () => {
  const first = await hashPassword('same password');
  const second = await hashPassword('same password');
  assert.notEqual(first, second);
});

test('gives moderators moderation rights but not operator rights', () => {
  // The lower ranks hold no panel sections, so they hold no effective
  // permission at all and cannot sign in to the panel.
  assert.equal(roleHasPanelAccess('moderator'), false);
  assert.equal(roleHasPanelAccess('member'), false);
  assert.equal(roleHasPanelAccess('administrator'), true);
  assert.equal(effectivePermissions('moderator', effectiveSections('moderator', null)).length, 0);
  assert.equal(roleHasPermission('admin', 'permissions:manage'), false);
  assert.equal(roleHasPermission('owner', 'permissions:manage'), true);
});

test('prevents an administrator from granting the owner role', () => {
  assert.equal(canAssignRole('owner', 'owner'), true);
  assert.equal(canAssignRole('admin', 'owner'), false);
  // Only the ranks above may hand out accounts at all.
  assert.equal(canAssignRole('admin', 'moderator'), false);
  assert.equal(canAssignRole('co-owner', 'moderator'), true);
  assert.equal(canAssignRole('ceo', 'manager'), true);
  assert.equal(canAssignRole('moderator', 'admin'), false);
});

test('grants a permission only when the account holds its section', () => {
  // The administrator role allows file writes, but the account must also hold
  // the files section for the permission to count.
  const withFiles = effectivePermissions('administrator', ['files', 'console']);
  assert.equal(withFiles.includes('files:write'), true);
  assert.equal(withFiles.includes('files:delete'), true);
  assert.equal(withFiles.includes('server:control'), false);

  const withoutFiles = effectivePermissions('administrator', ['console']);
  assert.equal(withoutFiles.includes('files:write'), false);
});

test('keeps the owner above every section and every permission', () => {
  const owner = effectivePermissions('owner', effectiveSections('owner', null));
  assert.equal(owner.includes('resources:lock'), true);
  assert.equal(owner.includes('settings:manage'), true);
  // Even an empty section list cannot lock the owner out.
  assert.equal(effectivePermissions('owner', []).length, owner.length);
});
