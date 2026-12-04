import fs from 'node:fs/promises';
import path from 'node:path';
import type { Config } from '../config.js';
import type { Db } from '../db.js';
import type {
  BanEntry,
  PlayerHistoryEntry,
  PlayerSummary,
  WhitelistEntry,
} from '../contract.js';
import type { MinecraftController } from './controller.js';
import { parsePlayerList } from './console-parse.js';

/**
 * Player management.
 *
 * Player state comes from the Minecraft server's own data files and from
 * console commands. Nothing here is simulated: when a value cannot be
 * read, it is reported as null rather than filled in with a placeholder.
 */
export class PlayerManager {
  constructor(
    private readonly config: Config,
    private readonly db: Db,
    private readonly controller: MinecraftController,
  ) {}

  private get serverRoot(): string {
    return this.config.serverDir;
  }

  /**
   * Reads the online player list.
   *
   * The `list` console command is the authoritative source while the
   * server runs. When it is offline the list is empty.
   */
  async onlinePlayers(): Promise<string[]> {
    if (this.controller.currentState !== 'online') return [];

    const response = await this.runCommand('list');
    return parsePlayerList(response);
  }

  /**
   * Runs a console command and returns what the server printed.
   *
   * The controller captures console output, so the response is collected
   * by watching for new lines after the command is sent.
   */
  private async runCommand(command: string, timeoutMs = 5000): Promise<string> {
    const collected: string[] = [];
    const listener = (line: { text: string }) => {
      collected.push(line.text);
    };

    this.controller.on('line', listener);
    try {
      this.controller.sendCommand(command, { internal: true });
      const deadline = Date.now() + timeoutMs;
      // The server answers on the next tick or two.
      while (Date.now() < deadline && collected.length === 0) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      // Give the response a moment to finish arriving.
      await new Promise((resolve) => setTimeout(resolve, 120));
    } finally {
      this.controller.off('line', listener);
    }

    return collected.join('\n');
  }

  /** Lists every player the panel has ever seen, with their current state. */
  async list(): Promise<{ players: PlayerSummary[]; online: number }> {
    const onlineNames = new Set(await this.onlinePlayers());
    const known = this.knownPlayers();
    const ops = await this.readOps();
    const whitelist = await this.readWhitelist();
    const bans = await this.readBans();

    // Include online players the panel has never recorded before.
    for (const name of onlineNames) {
      if (!known.has(name)) known.set(name, { uuid: null, firstSeen: null, lastSeen: null });
    }

    const players: PlayerSummary[] = [];

    for (const [name, record] of known) {
      const isOnline = onlineNames.has(name);
      players.push({
        name,
        uuid: record.uuid,
        online: isOnline,
        world: isOnline ? null : null,
        position: null,
        ping: null,
        op: ops.has(name),
        whitelisted: whitelist.has(name),
        banned: bans.has(name),
        firstSeen: record.firstSeen,
        lastSeen: record.lastSeen,
      });
    }

    players.sort((a, b) => {
      if (a.online !== b.online) return a.online ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    return { players, online: onlineNames.size };
  }

  /** Players recorded in the panel's own database. */
  private knownPlayers(): Map<string, { uuid: string | null; firstSeen: string | null; lastSeen: string | null }> {
    const rows = this.db
      .prepare('SELECT name, uuid, first_seen, last_seen FROM players')
      .all() as unknown as {
      name: string;
      uuid: string | null;
      first_seen: string | null;
      last_seen: string | null;
    }[];

    const map = new Map<string, { uuid: string | null; firstSeen: string | null; lastSeen: string | null }>();
    for (const row of rows) {
      map.set(row.name, { uuid: row.uuid, firstSeen: row.first_seen, lastSeen: row.last_seen });
    }
    return map;
  }

  /**
   * Reads the server's `ops.json` file, which lists server operators.
   */
  async readOps(): Promise<Set<string>> {
    const names = new Set<string>();
    try {
      const raw = await fs.readFile(path.join(this.serverRoot, 'ops.json'), 'utf8');
      const parsed = JSON.parse(raw) as { name?: string }[];
      for (const entry of parsed) {
        if (entry?.name) names.add(entry.name);
      }
    } catch {
      // The file may not exist yet on a fresh server.
    }
    return names;
  }

  /** Reads the server's `whitelist.json` file. */
  async readWhitelist(): Promise<Set<string>> {
    const names = new Set<string>();
    try {
      const raw = await fs.readFile(path.join(this.serverRoot, 'whitelist.json'), 'utf8');
      const parsed = JSON.parse(raw) as { name?: string }[];
      for (const entry of parsed) {
        if (entry?.name) names.add(entry.name);
      }
    } catch {
      // The file may not exist yet on a fresh server.
    }
    return names;
  }

  /** Reads the server's `banned-players.json` file. */
  async readBans(): Promise<Set<string>> {
    const names = new Set<string>();
    try {
      const raw = await fs.readFile(path.join(this.serverRoot, 'banned-players.json'), 'utf8');
      const parsed = JSON.parse(raw) as { name?: string }[];
      for (const entry of parsed) {
        if (entry?.name) names.add(entry.name);
      }
    } catch {
      // The file may not exist yet on a fresh server.
    }
    return names;
  }

  async whitelistEntries(): Promise<WhitelistEntry[]> {
    const names = await this.readWhitelist();
    return [...names].sort().map((name) => ({ name, addedAt: null }));
  }

  async opEntries(): Promise<WhitelistEntry[]> {
    const names = await this.readOps();
    return [...names].sort().map((name) => ({ name, addedAt: null }));
  }

  async banEntries(): Promise<BanEntry[]> {
    try {
      const raw = await fs.readFile(path.join(this.serverRoot, 'banned-players.json'), 'utf8');
      const parsed = JSON.parse(raw) as {
        name?: string;
        reason?: string;
        created?: string;
        source?: string;
        expires?: string;
      }[];
      return parsed
        .filter((entry) => entry?.name)
        .map((entry) => ({
          name: entry.name!,
          reason: entry.reason ?? null,
          bannedAt: entry.created ?? null,
          source: entry.source ?? null,
          expiresAt: entry.expires ?? null,
        }));
    } catch {
      return [];
    }
  }

  /**
   * Runs an operator action against a player.
   *
   * Each action uses the real Minecraft console command so the server
   * remains the source of truth.
   */
  async moderate(
    action: 'kick' | 'ban' | 'unban' | 'whitelist' | 'unwhitelist' | 'op' | 'deop',
    playerName: string,
    options: { reason?: string; durationMinutes?: number } = {},
  ): Promise<void> {
    const name = validatePlayerName(playerName);
    let command: string;

    switch (action) {
      case 'kick':
        command = `kick ${name}${options.reason ? ` ${sanitizeReason(options.reason)}` : ''}`;
        break;
      case 'ban':
        command = `ban ${name}${options.reason ? ` ${sanitizeReason(options.reason)}` : ''}`;
        break;
      case 'unban':
        command = `unban ${name}`;
        break;
      case 'whitelist':
        command = `whitelist add ${name}`;
        break;
      case 'unwhitelist':
        command = `whitelist remove ${name}`;
        break;
      case 'op':
        command = `op ${name}`;
        break;
      case 'deop':
        command = `deop ${name}`;
        break;
      default:
        throw new Error(`Unsupported action: ${action}`);
    }

    this.controller.sendCommand(command);
  }

  /** Sends a chat announcement to every online player. */
  announce(message: string): void {
    const clean = sanitizeReason(message);
    this.controller.sendCommand(`say ${clean}`);
  }

  /** Records a player action in the panel's history. */
  recordEvent(playerName: string, action: PlayerHistoryEntry['action'], detail: string | null, actor: string): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        'INSERT INTO player_events (player_name, action, detail, actor, at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(playerName, action, detail, actor, now);

    this.db
      .prepare(
        `INSERT INTO players (name, first_seen, last_seen) VALUES (?, ?, ?)
         ON CONFLICT(name) DO UPDATE SET last_seen = excluded.last_seen`,
      )
      .run(playerName, now, now);
  }

  history(playerName: string, limit = 100): PlayerHistoryEntry[] {
    const rows = this.db
      .prepare(
        `SELECT id, player_name, action, detail, actor, at
           FROM player_events WHERE player_name = ? ORDER BY id DESC LIMIT ?`,
      )
      .all(playerName, limit) as unknown as {
      id: number;
      player_name: string;
      action: string;
      detail: string | null;
      actor: string;
      at: string;
    }[];

    return rows.map((row) => ({
      id: row.id,
      playerName: row.player_name,
      action: row.action as PlayerHistoryEntry['action'],
      detail: row.detail,
      actor: row.actor,
      at: row.at,
    }));
  }

  /** Every recorded player event, newest first. */
  recentHistory(limit = 200): PlayerHistoryEntry[] {
    const rows = this.db
      .prepare(
        `SELECT id, player_name, action, detail, actor, at
           FROM player_events ORDER BY id DESC LIMIT ?`,
      )
      .all(limit) as unknown as {
      id: number;
      player_name: string;
      action: string;
      detail: string | null;
      actor: string;
      at: string;
    }[];

    return rows.map((row) => ({
      id: row.id,
      playerName: row.player_name,
      action: row.action as PlayerHistoryEntry['action'],
      detail: row.detail,
      actor: row.actor,
      at: row.at,
    }));
  }
}

/** Minecraft names are alphanumeric with underscores, up to 16 characters. */
export function validatePlayerName(name: string): string {
  const trimmed = name.trim();
  if (!/^[A-Za-z0-9_]{1,16}$/.test(trimmed)) {
    throw new Error('That is not a valid Minecraft player name.');
  }
  return trimmed;
}

/**
 * Removes characters that would break a console command.
 * Newlines are stripped so a reason cannot inject extra commands.
 */
export function sanitizeReason(reason: string): string {
  return reason.replace(/[\r\n]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 255);
}
