import fs from 'node:fs';
import path from 'node:path';
import type { Config } from '../config.js';
import type { MinecraftController } from './controller.js';

/**
 * Minecraft server management.
 *
 * Everything here uses commands the vanilla server understands, or the
 * server's own data files, so no extra plugin is required. Where a feature
 * genuinely needs a plugin (muting), the panel says so instead of pretending.
 */
export interface OpEntry {
  uuid: string;
  name: string;
  level: number;
}

export interface InventorySlot {
  slot: number;
  item: string;
  count: number;
}

export class MinecraftManagement {
  constructor(
    private readonly config: Config,
    private readonly controller: MinecraftController,
  ) {}

  /** Path inside the server directory. */
  private file(name: string): string {
    return path.join(this.config.serverDir, name);
  }

  /**
   * Runs a console command and returns the lines it produced.
   *
   * The server answers on its own console, so the reply is collected from
   * the same stream the operator sees.
   */
  async runCommand(command: string, timeoutMs = 6000): Promise<string> {
    const collected: string[] = [];
    const listener = (line: { text: string }) => collected.push(line.text);
    this.controller.on('line', listener);
    try {
      this.controller.sendCommand(command);
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline && collected.length === 0) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
    } catch {
      return '';
    } finally {
      this.controller.off('line', listener);
    }
    return collected.join('\n');
  }

  /** The message of the day, as configured in server.properties. */
  motd(): { motd: string; file: string; restartRequired: boolean } {
    const raw = this.readProperties();
    const motd = raw.motd ?? 'A Minecraft Server';
    // Paper reads the MOTD when it starts, so a change needs a restart.
    return { motd, file: 'server.properties', restartRequired: true };
  }

  /**
   * Writes a new MOTD into server.properties.
   *
   * The previous file is kept next to it so the change can be undone.
   */
  setMotd(motd: string): { motd: string; restartRequired: boolean } {
    const file = this.file('server.properties');
    if (!fs.existsSync(file)) throw new Error('server.properties was not found in the server directory.');
    const backup = this.file('server.properties.kingdactyl.bak');
    fs.copyFileSync(file, backup);

    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    const next = lines.map((line) =>
      line.startsWith('motd=') ? `motd=${motd}` : line,
    );
    if (!lines.some((line) => line.startsWith('motd='))) next.push(`motd=${motd}`);
    fs.writeFileSync(file, next.join('\n'), 'utf8');

    return { motd, restartRequired: true };
  }

  /**
   * The MOTD the running server currently advertises.
   *
   * The console `list` command does not carry the MOTD, so the server is
   * asked the same way a Minecraft client does: with a status handshake on
   * the local port. The reply's `description` field is the MOTD that players
   * currently see. Null when the server does not answer.
   */
  async liveMotd(): Promise<string | null> {
    const description = await this.statusDescription();
    if (description === null) return null;
    return description.length > 0 ? description : null;
  }

  /**
   * Performs a server list ping against the local server and returns the
   * description (MOTD) it reports.
   */
  private async statusDescription(timeoutMs = 5000): Promise<string | null> {
    const port = this.config.publicPort;
    const net = await import('node:net');

    return new Promise<string | null>((resolve) => {
      let settled = false;
      const finish = (value: string | null): void => {
        if (settled) return;
        settled = true;
        try {
          socket.destroy();
        } catch {
          // The socket may already be closed.
        }
        resolve(value);
      };

      const socket = net.createConnection({ host: '127.0.0.1', port });
      socket.setTimeout(timeoutMs);

      let buffer = Buffer.alloc(0);
      socket.on('connect', () => {
        try {
          socket.write(buildStatusRequest(port));
        } catch {
          finish(null);
        }
      });
      socket.on('data', (chunk: Buffer) => {
        buffer = Buffer.concat([buffer, chunk]);
        const parsed = parseStatusDescription(buffer);
        if (parsed !== null) finish(parsed);
      });
      socket.on('timeout', () => finish(null));
      socket.on('error', () => finish(null));
      socket.on('close', () => finish(null));
    });
  }

  /**
   * Reads a player's inventory with the vanilla data command.
   *
   * `/data get entity <player> Inventory` returns the inventory as JSON,
   * which is the only inventory view the server exposes without a plugin.
   */
  async inventory(player: string): Promise<{ raw: string; items: InventorySlot[] }> {
    const reply = await this.runCommand(`data get entity ${player} Inventory`, 8000);
    const json = extractJsonArray(reply);
    if (!json) {
      return { raw: reply, items: [] };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(json);
    } catch {
      return { raw: reply, items: [] };
    }

    const items: InventorySlot[] = [];
    if (Array.isArray(parsed)) {
      parsed.forEach((entry, index) => {
        if (!entry || typeof entry !== 'object') return;
        const record = entry as Record<string, unknown>;
        const id = typeof record.id === 'string' ? record.id : typeof record.item === 'string' ? record.item : null;
        const count = typeof record.count === 'number' ? record.count : 1;
        if (id) items.push({ slot: index, item: id, count });
      });
    }
    return { raw: reply, items };
  }

  /**
   * Clears a player's inventory.
   *
   * The caller must confirm, because this cannot be undone.
   */
  async wipeInventory(player: string, confirmed: boolean): Promise<string> {
    if (!confirmed) throw new Error('The inventory wipe needs an explicit confirmation.');
    const reply = await this.runCommand(`data remove entity ${player} Inventory`, 8000);
    return reply || `The inventory of ${player} was cleared.`;
  }

  /** Operator entries, read from the server's own ops.json. */
  opEntries(): OpEntry[] {
    const file = this.file('ops.json');
    if (!fs.existsSync(file)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
      if (!Array.isArray(parsed)) return [];
      return parsed
        .map((entry) => {
          const record = entry as Record<string, unknown>;
          return {
            uuid: typeof record.uuid === 'string' ? record.uuid : '',
            name: typeof record.name === 'string' ? record.name : '',
            level: typeof record.level === 'number' ? record.level : 4,
          };
        })
        .filter((entry) => entry.uuid && entry.name);
    } catch {
      return [];
    }
  }

  /**
   * Adds or removes an operator entry.
   *
   * The file is edited directly so the operator can be tied to a verified
   * Minecraft UUID. Paper loads the file when the server starts.
   */
  setOpEntry(entry: OpEntry, enabled: boolean): OpEntry[] {
    const file = this.file('ops.json');
    const entries = this.opEntries();
    const filtered = entries.filter((existing) => existing.uuid !== entry.uuid);
    if (enabled) filtered.push(entry);
    fs.writeFileSync(file, `${JSON.stringify(filtered, null, 2)}\n`, 'utf8');
    return filtered;
  }

  /**
   * Finds the UUID the server knows for a player name.
   *
   * The server's own caches are used, so a UUID is only reported for a
   * player the server has actually seen.
   */
  resolveUuid(name: string): string | null {
    const lower = name.toLowerCase();
    for (const entry of this.opEntries()) {
      if (entry.name.toLowerCase() === lower) return entry.uuid;
    }

    for (const fileName of ['whitelist.json', 'banned-players.json']) {
      const file = this.file(fileName);
      if (!fs.existsSync(file)) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
        if (!Array.isArray(parsed)) continue;
        for (const entry of parsed) {
          const record = entry as Record<string, unknown>;
          const entryName = typeof record.name === 'string' ? record.name.toLowerCase() : '';
          if (entryName === lower && typeof record.uuid === 'string') return record.uuid;
        }
      } catch {
        /* unreadable file: ignore */
      }
    }

    const cache = this.file('usercache.json');
    if (fs.existsSync(cache)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(cache, 'utf8')) as unknown;
        if (Array.isArray(parsed)) {
          for (const entry of parsed) {
            const record = entry as Record<string, unknown>;
            const entryName = typeof record.name === 'string' ? record.name.toLowerCase() : '';
            if (entryName === lower && typeof record.uuid === 'string') return record.uuid;
          }
        }
      } catch {
        /* unreadable file: ignore */
      }
    }

    return null;
  }

  /** Bans an address with the vanilla ban-ip command. */
  async ipBan(ip: string, reason: string): Promise<string> {
    const reply = await this.runCommand(`ban-ip ${ip}${reason ? ` ${reason}` : ''}`);
    return reply || `Banned ${ip}.`;
  }

  /**
   * Mutes a player.
   *
   * The vanilla server has no mute command, so a mute-capable plugin has to
   * provide it. When no such plugin is installed the panel says so instead
   * of running a command the server would not understand.
   */
  async mute(player: string, reason: string): Promise<{ muted: boolean; message: string }> {
    const provider = this.muteProvider();
    if (!provider) {
      return {
        muted: false,
        message:
          'The server has no mute-capable plugin installed, so a chat mute cannot be applied. ' +
          'Install one from the Plugin Manager (EssentialsX is enough) and try again.',
      };
    }
    const reply = await this.runCommand(provider.command(player, reason));
    return { muted: true, message: reply || `Muted ${player}.` };
  }

  /** The installed plugin that can mute a player, if there is one. */
  muteProvider(): { name: string; command: (player: string, reason: string) => string } | null {
    const pluginsDir = this.file('plugins');
    if (!fs.existsSync(pluginsDir)) return null;
    const jars = fs
      .readdirSync(pluginsDir)
      .filter((name) => name.toLowerCase().endsWith('.jar'))
      .map((name) => name.toLowerCase());

    if (jars.some((name) => name.includes('essentials'))) {
      return {
        name: 'EssentialsX',
        command: (player, reason) => `mute ${player}${reason ? ` ${reason}` : ''}`,
      };
    }
    if (jars.some((name) => name.includes('chatcontrol'))) {
      return {
        name: 'ChatControl',
        command: (player, reason) => `chatcontrol mute ${player}${reason ? ` ${reason}` : ''}`,
      };
    }
    return null;
  }

  /** Reads server.properties into a plain object. */
  private readProperties(): Record<string, string> {
    const file = this.file('server.properties');
    const result: Record<string, string> = {};
    if (!fs.existsSync(file)) return result;
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const index = trimmed.indexOf('=');
      if (index <= 0) continue;
      result[trimmed.slice(0, index)] = trimmed.slice(index + 1);
    }
    return result;
  }
}

/**
 * Builds the packets for a server list ping.
 *
 * The handshake carries the protocol version, the host and the port; the
 * status request asks for the server list JSON.
 */
function buildStatusRequest(port: number): Buffer {
  const handshakeBody = Buffer.concat([
    writeVarInt(47),
    writeVarInt(Buffer.byteLength('127.0.0.1', 'utf8')),
    Buffer.from('127.0.0.1', 'utf8'),
    Buffer.from([(port >> 8) & 0xff, port & 0xff]),
    writeVarInt(1),
  ]);
  const handshake = writePacket(0x00, handshakeBody);
  const statusRequest = writePacket(0x00, Buffer.alloc(0));
  return Buffer.concat([handshake, statusRequest]);
}

/** Writes a Minecraft VarInt. */
function writeVarInt(value: number): Buffer {
  const bytes: number[] = [];
  let remaining = value;
  do {
    let byte = remaining & 0x7f;
    remaining >>>= 7;
    if (remaining !== 0) byte |= 0x80;
    bytes.push(byte);
  } while (remaining !== 0);
  return Buffer.from(bytes);
}

/** Writes a length-prefixed Minecraft packet. */
function writePacket(id: number, body: Buffer): Buffer {
  const payload = Buffer.concat([writeVarInt(id), body]);
  return Buffer.concat([writeVarInt(payload.length), payload]);
}

/**
 * Reads the description out of a server list ping reply.
 *
 * The reply is a VarInt-prefixed JSON document. Returns null while the reply
 * is incomplete, and an empty string when the server reports no MOTD.
 */
export function parseStatusDescription(buffer: Buffer): string | null {
  if (buffer.length < 2) return null;

  // Skip the packet length VarInt.
  let offset = 0;
  let length = 0;
  let shift = 0;
  for (;;) {
    if (offset >= buffer.length) return null;
    const byte = buffer[offset]!;
    offset += 1;
    length |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) break;
    shift += 7;
    if (shift > 21) return null;
  }

  // The next VarInt is the packet id, which is 0x00 for the status reply.
  let packetId = 0;
  shift = 0;
  for (;;) {
    if (offset >= buffer.length) return null;
    const byte = buffer[offset]!;
    offset += 1;
    packetId |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) break;
    shift += 7;
    if (shift > 21) return null;
  }
  if (packetId !== 0x00) return null;

  // Then the length of the JSON string.
  let jsonLength = 0;
  shift = 0;
  for (;;) {
    if (offset >= buffer.length) return null;
    const byte = buffer[offset]!;
    offset += 1;
    jsonLength |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) break;
    shift += 7;
    if (shift > 21) return null;
  }
  if (offset + jsonLength > buffer.length) return null;

  const json = buffer.subarray(offset, offset + jsonLength).toString('utf8');
  try {
    const parsed: unknown = JSON.parse(json);
    if (typeof parsed !== 'object' || parsed === null) return '';
    const description = (parsed as { description?: unknown }).description;
    if (typeof description === 'string') return description;
    if (typeof description === 'object' && description !== null) {
      const text = (description as { text?: unknown }).text;
      if (typeof text === 'string') return text;
    }
    return '';
  } catch {
    return '';
  }
}

/**
 * Extracts the inventory JSON from a console reply.
 *
 * The reply carries a log prefix such as "[12:00:00 INFO]", whose brackets
 * are not JSON, so every candidate is parsed and the first real array wins.
 */
export function extractJsonArray(text: string): string | null {
  let index = text.indexOf('[');
  while (index >= 0) {
    const candidate = balancedArray(text, index);
    if (candidate) {
      try {
        const parsed: unknown = JSON.parse(candidate);
        if (Array.isArray(parsed)) return candidate;
      } catch {
        /* not a JSON array, try the next bracket */
      }
    }
    index = text.indexOf('[', index + 1);
  }
  return null;
}

/** The balanced bracket expression that starts at the given position. */
function balancedArray(text: string, start: number): string | null {
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let index = start; index < text.length; index += 1) {
    const char = text[index];

    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }

    if (char === '"') inString = true;
    else if (char === '[') depth += 1;
    else if (char === ']') {
      depth -= 1;
      if (depth === 0) return text.slice(start, index + 1);
    }
  }
  return null;
}
