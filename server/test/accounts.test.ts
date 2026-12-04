import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db.js';
import { AccountService } from '../src/accounts.js';
import { extractJsonArray, parseStatusDescription } from '../src/minecraft/management.js';

function newAccounts() {
  const db = openDatabase(':memory:');
  return { db, accounts: new AccountService(db) };
}

test('a new account gets an immutable identifier', () => {
  const { accounts } = newAccounts();
  const created = accounts.create({
    username: 'owner',
    passwordHash: 'hash',
    role: 'owner',
  });

  assert.ok(created.accountId.length > 0, 'the account has an identifier');
  assert.equal(accounts.get(created.id)?.accountId, created.accountId);

  // Renaming does not change the identifier.
  accounts.rename(created.id, 'king');
  const renamed = accounts.get(created.id);
  assert.equal(renamed?.username, 'king');
  assert.equal(renamed?.accountId, created.accountId);
});

test('ownership is bound to the account identifier', () => {
  const { accounts } = newAccounts();
  const owner = accounts.create({ username: 'owner', passwordHash: 'hash', role: 'owner' });
  const staff = accounts.create({ username: 'staff', passwordHash: 'hash', role: 'admin' });

  assert.equal(accounts.ownerAccountId(), owner.accountId);
  assert.equal(accounts.isOwner(owner.accountId), true);
  assert.equal(accounts.isOwner(staff.accountId), false);

  // A second account with the owner role does not own the panel.
  accounts.setRole(staff.id, 'owner');
  assert.equal(accounts.ownerAccountId(), owner.accountId);
  assert.equal(accounts.isOwner(staff.accountId), false);
});

test('an account can be disabled and enabled again', () => {
  const { accounts } = newAccounts();
  const owner = accounts.create({ username: 'owner', passwordHash: 'hash', role: 'owner' });
  const staff = accounts.create({ username: 'staff', passwordHash: 'hash', role: 'moderator' });

  accounts.setDisabled(staff.id, true);
  assert.equal(accounts.get(staff.id)?.disabled, true);
  accounts.setDisabled(staff.id, false);
  assert.equal(accounts.get(staff.id)?.disabled, false);
  assert.equal(accounts.get(owner.id)?.disabled, false);
});

test('a Minecraft identity is stored with the account', () => {
  const { accounts } = newAccounts();
  const owner = accounts.create({ username: 'owner', passwordHash: 'hash', role: 'owner' });

  accounts.setMinecraftIdentity(owner.id, {
    name: 'Kingez341YT',
    uuid: '069a79f4-44e9-4726-a5be-fca90e38aaf5',
    autoOp: true,
  });

  const updated = accounts.get(owner.id);
  assert.equal(updated?.minecraftUuid, '069a79f4-44e9-4726-a5be-fca90e38aaf5');
  assert.equal(updated?.autoOp, true);
});

test('the inventory JSON is extracted from a console reply', () => {
  const reply =
    '[12:00:00 INFO]: [Server thread/INFO]: [{"id":"minecraft:stone","count":64}]';
  const json = extractJsonArray(reply);
  assert.ok(json);
  const parsed = JSON.parse(json) as { id: string; count: number }[];
  assert.equal(parsed[0].id, 'minecraft:stone');
  assert.equal(parsed[0].count, 64);
});

test('a reply without an array yields nothing', () => {
  assert.equal(extractJsonArray('[12:00:00 INFO]: Unknown command'), null);
});

test('the MOTD is read from a server list ping reply', () => {
  const json = JSON.stringify({
    version: { name: 'Paper 26.3' },
    players: { max: 50, online: 0 },
    description: { text: 'your Minecraft server' },
  });
  const payload = Buffer.from(json, 'utf8');
  const packet = Buffer.concat([
    Buffer.from([payload.length]),
    Buffer.from([0x00]),
    Buffer.from([payload.length]),
    payload,
  ]);
  assert.equal(parseStatusDescription(packet), 'your Minecraft server');
});

test('an incomplete ping reply yields nothing', () => {
  assert.equal(parseStatusDescription(Buffer.alloc(0)), null);
  assert.equal(parseStatusDescription(Buffer.from([0x10, 0x00])), null);
});
