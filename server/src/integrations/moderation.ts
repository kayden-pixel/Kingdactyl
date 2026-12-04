export interface ModerationConfig {
  blockedWords: string[];
  maxMentions: number;
  maxLinks: number;
  blockInvites: boolean;
  exemptRoles: string[];
}
export class LocalModeration {
  private recent = new Map<string, { text: string; count: number; at: number; burst: number }>();
  constructor(private config: ModerationConfig) {}
  inspect(user: string, text: string, roles: string[], now = Date.now()): string | null {
    if (roles.some((r) => this.config.exemptRoles.includes(r))) return null;
    if (this.recent.size >= 10000) {
      for (const [key, v] of this.recent) if (now - v.at > 60000) this.recent.delete(key);
      if (this.recent.size >= 10000) return 'moderation_capacity';
    }
    const prior = this.recent.get(user),
      same = prior && now - prior.at < 15000 && prior.text === text;
    const row = {
      text: text.slice(0, 2000),
      count: same ? prior.count + 1 : 1,
      at: now,
      burst: prior && now - prior.at < 3000 ? prior.burst + 1 : 1,
    };
    this.recent.set(user, row);
    if (row.count >= 3) return 'repeated_messages';
    if (row.burst >= 6) return 'spam';
    if ((text.match(/<@!?\d+>|@everyone|@here/g) ?? []).length > this.config.maxMentions)
      return 'mass_mentions';
    if (this.config.blockInvites && /discord(?:\.gg|(?:app)?\.com\/invite)\//i.test(text))
      return 'invite_link';
    if ((text.match(/https?:\/\//gi) ?? []).length > this.config.maxLinks) return 'excessive_links';
    if (
      this.config.blockedWords.some(
        (word) => word && text.toLowerCase().includes(word.toLowerCase()),
      )
    )
      return 'blocked_word';
    return null;
  }
}
export function relayEligible(
  message: { bot: boolean; webhookId?: string | null; guildId: string | null; channelId: string },
  guild: string,
  channel: string,
) {
  return (
    !message.bot && !message.webhookId && message.guildId === guild && message.channelId === channel
  );
}
