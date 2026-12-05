import type { Config } from '../config.js';
import { Client, GatewayIntentBits, PermissionFlagsBits, Options } from 'discord.js';
import express from 'express';
import {
  randomBytes,
  timingSafeEqual,
  createHash,
  createCipheriv,
  createDecipheriv,
} from 'node:crypto';
import type { Db } from '../db.js';
import { RateLimiter } from '../auth/rate-limit.js';
import { requirePermission } from '../auth/session.js';
import { LocalModeration, relayEligible } from './moderation.js';
import { redact } from '../diagnostics/errors.js';

export class DiscordBridge {
  readonly router = express.Router();
  private values: Record<string, string> = {};
  private client: Client | null = null;
  private connected = false;
  private lastError: string | null = null;
  private lastPluginAt = 0;
  private messages: { id: string; text: string }[] = [];
  private seen = new Set<string>();
  private inflight = new Set<string>();
  private codes = new Map<string, { discord: string; expires: number }>();
  private limiter = new RateLimiter(30, 60000);
  private moderation = new LocalModeration({
    blockedWords: [],
    maxMentions: 3,
    maxLinks: 3,
    blockInvites: true,
    exemptRoles: [],
  });
  constructor(
    private db: Db,
    config: Config,
    private audit: (actor: string, action: string) => void,
  ) {
    const names = [
      'TOKEN',
      'GUILD',
      'CHAT_CHANNEL',
      'MODERATION',
      'TIMEOUT',
      'BLOCKED_WORDS',
      'EXEMPT_ROLES',
    ];
    for (const name of names)
      this.values['KINGDACTYL_DISCORD_' + name] = process.env['KINGDACTYL_DISCORD_' + name] ?? '';
    this.values.KINGDACTYL_BRIDGE_TOKEN = process.env.KINGDACTYL_BRIDGE_TOKEN ?? '';
    db.exec(
      'CREATE TABLE IF NOT EXISTS discord_configuration(id INTEGER PRIMARY KEY CHECK(id=1),payload TEXT NOT NULL)',
    );
    const key = createHash('sha256')
      .update(config.sessionSecret + 'discord-v1')
      .digest();
    const saved = db.prepare('SELECT payload FROM discord_configuration WHERE id=1').get() as
      { payload: string } | undefined;
    if (saved) {
      try {
        const b = Buffer.from(saved.payload, 'base64'),
          c = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
        c.setAuthTag(b.subarray(12, 28));
        this.values = JSON.parse(Buffer.concat([c.update(b.subarray(28)), c.final()]).toString());
      } catch {
        this.values = {};
        this.lastError = 'Stored Discord credentials could not be decrypted.';
      }
    }
    const save = () => {
      const nonce = randomBytes(12),
        c = createCipheriv('aes-256-gcm', key, nonce),
        body = Buffer.concat([c.update(JSON.stringify(this.values)), c.final()]);
      db.prepare(
        'INSERT INTO discord_configuration VALUES(1,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload',
      ).run(Buffer.concat([nonce, c.getAuthTag(), body]).toString('base64'));
    };
    this.router.get('/discord/config', requirePermission('settings:manage'), (_req, res) =>
      res.json({
        configured: Boolean(this.values.KINGDACTYL_DISCORD_TOKEN),
        guild: this.values.KINGDACTYL_DISCORD_GUILD ?? '',
        channel: this.values.KINGDACTYL_DISCORD_CHAT_CHANNEL ?? '',
        moderation: this.values.KINGDACTYL_DISCORD_MODERATION === '1',
        timeouts: this.values.KINGDACTYL_DISCORD_TIMEOUT === '1',
        blockedWords: this.values.KINGDACTYL_DISCORD_BLOCKED_WORDS ?? '',
        exemptRoles: this.values.KINGDACTYL_DISCORD_EXEMPT_ROLES ?? '',
      }),
    );
    this.router.put('/discord/config', requirePermission('settings:manage'), (req, res) => {
      void (async () => {
        const b = req.body ?? {};
        if (
          Object.keys(b).some(
            (k) =>
              ![
                'token',
                'bridgeToken',
                'guild',
                'channel',
                'moderation',
                'timeouts',
                'blockedWords',
                'exemptRoles',
              ].includes(k),
          ) ||
          typeof b.token !== 'string' ||
          b.token.length > 4096 ||
          /[\r\n]/.test(b.token) ||
          typeof b.bridgeToken !== 'string' ||
          (b.bridgeToken || this.values.KINGDACTYL_BRIDGE_TOKEN || '').length < 32 ||
          b.bridgeToken.length > 512 ||
          !/^\d{15,22}$/.test(b.guild) ||
          !/^\d{15,22}$/.test(b.channel) ||
          typeof b.moderation !== 'boolean' ||
          typeof b.timeouts !== 'boolean' ||
          typeof b.blockedWords !== 'string' ||
          b.blockedWords.length > 4000 ||
          typeof b.exemptRoles !== 'string' ||
          b.exemptRoles.length > 4000
        ) {
          res.status(400).json({ error: 'invalid_configuration' });
          return;
        }
        this.stop();
        this.messages = [];
        this.codes.clear();
        this.seen.clear();
        this.values = {
          KINGDACTYL_DISCORD_TOKEN: b.token || this.values.KINGDACTYL_DISCORD_TOKEN || '',
          KINGDACTYL_BRIDGE_TOKEN: b.bridgeToken || this.values.KINGDACTYL_BRIDGE_TOKEN || '',
          KINGDACTYL_DISCORD_GUILD: b.guild,
          KINGDACTYL_DISCORD_CHAT_CHANNEL: b.channel,
          KINGDACTYL_DISCORD_MODERATION: b.moderation ? '1' : '0',
          KINGDACTYL_DISCORD_TIMEOUT: b.timeouts ? '1' : '0',
          KINGDACTYL_DISCORD_BLOCKED_WORDS: b.blockedWords,
          KINGDACTYL_DISCORD_EXEMPT_ROLES: b.exemptRoles,
        };
        save();
        this.audit(req.authUser!.username, 'discord.configure');
        await this.start();
        res.json({ ok: true, connected: this.connected });
      })().catch(() => res.status(503).json({ error: 'discord_configuration_failed' }));
    });
    this.router.delete('/discord/config', requirePermission('settings:manage'), (req, res) => {
      this.stop();
      this.lastPluginAt = 0;
      this.values = {};
      this.messages = [];
      this.codes.clear();
      this.seen.clear();
      save();
      this.audit(req.authUser!.username, 'discord.disconnect');
      res.json({ ok: true });
    });
    db.exec(
      'CREATE TABLE IF NOT EXISTS discord_links(discord_id TEXT PRIMARY KEY,minecraft_uuid TEXT UNIQUE NOT NULL,player_name TEXT NOT NULL,linked_at TEXT NOT NULL)',
    );
    this.router.get('/discord/status', requirePermission('settings:view'), (_req, res) =>
      res.json({
        enabled: Boolean(this.values.KINGDACTYL_DISCORD_TOKEN),
        connected: this.connected,
        pluginOnline: Date.now() - this.lastPluginAt < 15000,
        lastError: this.lastError,
        protocol: 1,
        aiModeration: false,
        consoleStreaming: false,
      }),
    );
    this.router.use('/bridge', (req, res, next) => {
      const secret = this.values.KINGDACTYL_BRIDGE_TOKEN ?? '',
        given = req.headers.authorization ?? '';
      const expected = 'Bearer ' + secret;
      if (
        secret.length < 32 ||
        Buffer.byteLength(given) !== Buffer.byteLength(expected) ||
        !timingSafeEqual(Buffer.from(given), Buffer.from(expected))
      ) {
        res.status(401).json({ error: 'unauthorized' });
        return;
      }
      if (!this.limiter.check(req.path + ':' + (req.body?.player ?? 'bridge')).allowed) {
        res.status(429).json({ error: 'rate_limited' });
        return;
      }
      next();
    });
    this.router.get('/bridge/messages', (_req, res) => {
      this.lastPluginAt = Date.now();
      res.json({ protocol: 1, messages: this.messages });
    });
    this.router.post('/bridge/events', (req, res) => {
      void this.event(req.body)
        .then((result) => res.json(result))
        .catch((error: unknown) =>
          res
            .status(error instanceof Error && error.message === 'invalid event' ? 400 : 503)
            .json({
              error:
                error instanceof Error && error.message === 'invalid event'
                  ? 'invalid_event'
                  : 'discord_unavailable',
            }),
        );
    });
  }
  async start(): Promise<void> {
    this.moderation = new LocalModeration({
      blockedWords: (this.values.KINGDACTYL_DISCORD_BLOCKED_WORDS ?? '').split(',').filter(Boolean),
      maxMentions: 3,
      maxLinks: 3,
      blockInvites: true,
      exemptRoles: (this.values.KINGDACTYL_DISCORD_EXEMPT_ROLES ?? '').split(','),
    });
    const token = this.values.KINGDACTYL_DISCORD_TOKEN;
    if (!token) return;
    if (!this.values.KINGDACTYL_DISCORD_GUILD || !this.values.KINGDACTYL_DISCORD_CHAT_CHANNEL) {
      this.lastError = 'Missing guild/channel configuration.';
      return;
    }
    const client = new Client({
      intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
      ],
      allowedMentions: { parse: [] },
      makeCache: Options.cacheWithLimits({ MessageManager: 100 }),
      sweepers: { messages: { interval: 300, lifetime: 600 } },
    });
    this.client = client;
    client.on('error', () => {
      this.lastError = 'Discord connection error; check permissions and token locally.';
    });
    client.on('shardDisconnect', () => {
      this.connected = false;
    });
    client.on('clientReady', () => {
      this.connected = true;
      this.lastError = null;
    });
    client.on('messageCreate', (message) => {
      void (async () => {
        const guild = this.values.KINGDACTYL_DISCORD_GUILD!,
          channel = this.values.KINGDACTYL_DISCORD_CHAT_CHANNEL!;
        if (
          !relayEligible(
            {
              bot: message.author.bot,
              webhookId: message.webhookId,
              guildId: message.guildId,
              channelId: message.channelId,
            },
            guild,
            channel,
          )
        )
          return;
        if (!this.limiter.check('discord:' + message.author.id).allowed) return;
        if (message.content === '!kdlink') {
          for (const [code, v] of this.codes) if (v.expires < Date.now()) this.codes.delete(code);
          if (this.codes.size >= 1000) return;
          const code = randomBytes(8).toString('hex');
          this.codes.set(code, { discord: message.author.id, expires: Date.now() + 300000 });
          await message.author.send(
            'In Minecraft, run /kdlink ' + code + ' within five minutes. Keep this code private.',
          );
          return;
        }
        const reason =
          this.values.KINGDACTYL_DISCORD_MODERATION === '1'
            ? this.moderation.inspect(
                message.author.id,
                message.content,
                message.member?.roles.cache.map((r) => r.id) ?? [],
              )
            : null;
        if (reason) {
          this.audit(message.author.id, 'discord.moderation.' + reason);
          await message.reply({
            content: 'Please review this server’s chat rules. A moderator can review this warning.',
            allowedMentions: { parse: [] },
          });
          if (
            this.values.KINGDACTYL_DISCORD_TIMEOUT === '1' &&
            message.member?.moderatable &&
            message.guild?.members.me?.permissions.has(PermissionFlagsBits.ModerateMembers)
          )
            await message.member.timeout(60000, 'Local moderation: ' + reason);
          return;
        }
        this.messages.push({
          id: message.id,
          text: `[Discord] ${message.author.username}: ${redact(message.content).slice(0, 1000)}`,
        });
        this.messages = this.messages.slice(-100);
      })().catch(() => {
        this.lastError = 'Discord action failed; check channel permissions and DM settings.';
      });
    });
    try {
      await client.login(token);
    } catch {
      this.lastError = 'Discord sign-in failed. Check token and Gateway intents.';
      client.destroy();
      this.client = null;
    }
  }
  stop(): void {
    this.client?.destroy();
    this.client = null;
    this.connected = false;
  }
  private async send(text: string): Promise<void> {
    if (!this.client?.isReady()) throw Error('discord offline');
    const channel = await this.client.channels.fetch(this.values.KINGDACTYL_DISCORD_CHAT_CHANNEL!);
    if (!channel?.isTextBased() || !('send' in channel)) throw Error('channel unavailable');
    await channel.send({ content: redact(text).slice(0, 1800), allowedMentions: { parse: [] } });
  }
  private async event(body: unknown): Promise<{ ok: boolean; protocol: number; linked?: boolean }> {
    const b = body as Record<string, unknown>;
    if (
      !b ||
      b.protocol !== 1 ||
      typeof b.id !== 'string' ||
      !/^[-\w]{1,80}$/.test(b.id) ||
      typeof b.type !== 'string' ||
      !['chat', 'join', 'leave', 'startup', 'shutdown', 'link'].includes(b.type)
    )
      throw Error('invalid event');
    if (this.seen.has(b.id)) return { ok: true, protocol: 1 };
    if (this.inflight.has(b.id)) throw Error('event pending');
    this.lastPluginAt = Date.now();
    if (this.seen.size >= 2000) this.seen.clear();
    if (b.type === 'link') {
      const code = typeof b.code === 'string' ? b.code : '',
        entry = this.codes.get(code);
      this.codes.delete(code);
      if (
        !entry ||
        entry.expires < Date.now() ||
        typeof b.uuid !== 'string' ||
        !/^[-a-f0-9]{36}$/i.test(b.uuid) ||
        typeof b.player !== 'string' ||
        !/^\w{1,16}$/.test(b.player)
      )
        return { ok: false, protocol: 1, linked: false };
      this.db
        .prepare(
          'INSERT INTO discord_links VALUES(?,?,?,?) ON CONFLICT(discord_id) DO UPDATE SET minecraft_uuid=excluded.minecraft_uuid,player_name=excluded.player_name,linked_at=excluded.linked_at',
        )
        .run(entry.discord, b.uuid, b.player, new Date().toISOString());
      this.audit(entry.discord, 'discord.link');
      this.seen.add(b.id);
      return { ok: true, protocol: 1, linked: true };
    }
    const player =
      typeof b.player === 'string' && /^\w{1,16}$/.test(b.player) ? b.player : 'Server';
    const text = typeof b.text === 'string' ? b.text.slice(0, 1000) : '';
    this.inflight.add(b.id);
    try {
      await this.send(
        b.type === 'chat' ? `[Minecraft] ${player}: ${text}` : `[Minecraft] ${player} ${b.type}`,
      );
      this.seen.add(b.id);
      return { ok: true, protocol: 1 };
    } finally {
      this.inflight.delete(b.id);
    }
  }
}
