import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LocalModeration, relayEligible } from '../src/integrations/moderation.js';
test('local rules work without AI and honor exempt roles', () => {
  const rules = new LocalModeration({
    blockedWords: ['forbidden'],
    maxMentions: 1,
    maxLinks: 1,
    blockInvites: true,
    exemptRoles: ['mod'],
  });
  assert.equal(rules.inspect('a', 'forbidden', []), 'blocked_word');
  assert.equal(rules.inspect('b', 'forbidden', ['mod']), null);
  assert.equal(rules.inspect('c', '@everyone @here', []), 'mass_mentions');
  assert.equal(rules.inspect('d', 'discord.gg/invite', []), 'invite_link');
  assert.equal(rules.inspect('e', 'https://one https://two', []), 'excessive_links');
  rules.inspect('f', 'same', [], 100);
  rules.inspect('f', 'same', [], 200);
  assert.equal(rules.inspect('f', 'same', [], 300), 'repeated_messages');
});
test('bot and webhook echoes never enter the Minecraft relay', () => {
  const base = { bot: false, webhookId: null, guildId: 'guild', channelId: 'chat' };
  assert.equal(relayEligible(base, 'guild', 'chat'), true);
  assert.equal(relayEligible({ ...base, bot: true }, 'guild', 'chat'), false);
  assert.equal(relayEligible({ ...base, webhookId: 'hook' }, 'guild', 'chat'), false);
  assert.equal(relayEligible(base, 'other', 'chat'), false);
});
