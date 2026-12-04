import fs from 'node:fs';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import type { Config } from '../config.js';
import type {
  MetricPoint,
  PerformanceSnapshot,
  ResourceUsage,
  ServerStatus,
} from '../contract.js';
import type { MinecraftController } from './controller.js';
import { parsePlayerCount, parseServerVersion, stripAnsi, type ServerVersionInfo } from './console-parse.js';

/**
 * Performance monitoring.
 *
 * Every value is measured from the running system. When a metric cannot
 * be measured on the current platform it is reported as null so the
 * dashboard can show it as unavailable rather than inventing a number.
 */
export class PerformanceMonitor {
  private readonly points: MetricPoint[] = [];
  private timer: NodeJS.Timeout | null = null;
  private lastTps: [number, number, number] | null = null;
  /** Cached version information read from the console output. */
  private cachedVersion: { at: number; info: ServerVersionInfo } | null = null;
  /** Cached player count, so the server is not asked twice in a row. */
  private playerCountCache: { at: number; value: number | null } | null = null;  private lastMspt: number | null = null;
  private joinCount = 0;
  private leaveCount = 0;
  private knownPlayers = new Set<string>();

  constructor(
    private readonly config: Config,
    private readonly controller: MinecraftController,
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.sample().catch(() => undefined);
    }, this.config.metricsIntervalMs);
    // The sampler must not keep the process alive on shutdown.
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** Records a join so the dashboard can show activity counts. */
  noteJoin(playerName: string): void {
    if (this.knownPlayers.has(playerName)) return;
    this.knownPlayers.add(playerName);
    this.joinCount += 1;
  }

  /** Records a leave so the dashboard can show activity counts. */
  noteLeave(playerName: string): void {
    if (!this.knownPlayers.delete(playerName)) return;
    this.leaveCount += 1;
  }

  /** Takes one measurement and stores it for the graphs. */
  async sample(): Promise<PerformanceSnapshot> {
    const cpuPercent = this.controller.sampleCpuPercent();
    const memoryBytes = this.controller.readMemoryBytes();
    const playerCount = await this.playerCount();

    const point: MetricPoint = {
      at: Date.now(),
      cpuPercent,
      memoryBytes,
      tps: this.lastTps ? this.lastTps[0] : null,
      players: playerCount,
    };

    this.points.push(point);
    const maxPoints = this.config.metricsRetention;
    if (this.points.length > maxPoints) {
      this.points.splice(0, this.points.length - maxPoints);
    }

    return {
      tps: this.lastTps,
      mspt: this.lastMspt,
      players: { online: playerCount, joins: this.joinCount, leaves: this.leaveCount },
      resource: this.resourceUsage(cpuPercent, memoryBytes),
      at: Date.now(),
    };
  }

  /**
   * Reads TPS and MSPT from the server.
   *
   * Paper reports these through the `tps` and `mspt` console commands.
   * The command is issued, and the reply is parsed from the console.
   */
  async refreshTickMetrics(): Promise<void> {
    if (this.controller.currentState !== 'online') return;

    const tpsResponse = await this.runConsoleCommand('tps');
    const tps = parseTps(tpsResponse);
    if (tps) this.lastTps = tps;

    const msptResponse = await this.runConsoleCommand('mspt');
    const mspt = parseMspt(msptResponse);
    if (mspt !== null) this.lastMspt = mspt;
  }

  /** Runs a console command and captures the lines it produces. */
  private async runConsoleCommand(command: string, timeoutMs = 4000): Promise<string> {
    const collected: string[] = [];
    const listener = (line: { text: string }) => {
      collected.push(line.text);
    };

    this.controller.on('line', listener);
    try {
      this.controller.sendCommand(command, { internal: true });
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline && collected.length === 0) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    } catch {
      return '';
    } finally {
      this.controller.off('line', listener);
    }

    return collected.join('\n');
  }

  /**
   * Number of players currently online, or null when it cannot be read.
   *
   * The result is cached for a few seconds so that a dashboard refresh and a
   * metrics sample do not both ask the server for the player list.
   */
  async playerCount(): Promise<number | null> {
    const now = Date.now();
    if (this.playerCountCache && now - this.playerCountCache.at < 10_000) {
      return this.playerCountCache.value;
    }

    let value: number | null = null;
    if (this.controller.currentState === 'online') {
      try {
        const response = await this.runConsoleCommand('list');
        value = parsePlayerCount(response);
      } catch {
        value = null;
      }
    }

    this.playerCountCache = { at: now, value };
    return value;
  }

  /** Measures the Minecraft process and the host it runs on. */
  resourceUsage(cpuPercent?: number | null, memoryBytes?: number | null): ResourceUsage {
    const cpu = cpuPercent === undefined ? this.controller.sampleCpuPercent() : cpuPercent;
    const memory = memoryBytes === undefined ? this.controller.readMemoryBytes() : memoryBytes;

    const cgroup = (name: string): number | null => {
      for (const file of name === 'limit' ? ['/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/memory/memory.limit_in_bytes'] : ['/sys/fs/cgroup/memory.current', '/sys/fs/cgroup/memory/memory.usage_in_bytes']) {
        try { const value = Number(fs.readFileSync(file, 'utf8').trim()); if (Number.isFinite(value) && value > 0 && value < os.totalmem() * 2) return value; } catch { /* next layout */ }
      }
      return null;
    };
    const allocation = Number(process.env.KINGDACTYL_VPS_MEMORY_BYTES) || null;
    const measuredLimit = cgroup('limit');
    const totalMemory = allocation && measuredLimit ? Math.min(allocation, measuredLimit) : allocation ?? measuredLimit;
    const rawUsed = cgroup('used');
    const usedMemory = rawUsed && totalMemory && rawUsed <= totalMemory ? rawUsed : null;

    return {
      cpuPercent: cpu,
      memoryBytes: memory,
      memoryLimitBytes: this.jvmHeapLimit(),
      hostMemoryUsedBytes: totalMemory === null ? null : usedMemory,
      hostMemoryTotalBytes: totalMemory,
      loadAverage: null,
      disk: this.diskUsage(),
    };
  }

  /** The JVM heap limit, parsed from the configured -Xmx flag. */
  private jvmHeapLimit(): number | null {
    for (const flag of this.config.javaMemory) {
      const match = /^-Xmx(\d+)([KMG])?$/i.exec(flag);
      if (match) {
        const value = Number.parseInt(match[1]!, 10);
        const unit = (match[2] ?? 'M').toUpperCase();
        const multiplier = unit === 'G' ? 1024 ** 3 : unit === 'K' ? 1024 : 1024 ** 2;
        return value * multiplier;
      }
    }
    return null;
  }

  /** System load average, available on Linux and macOS. */
  private loadAverage(): [number, number, number] | null {
    const load = os.loadavg();
    if (!load || load.length < 3) return null;
    const values = [load[0], load[1], load[2]];
    if (values.some((value) => value === undefined || !Number.isFinite(value))) return null;
    return values as [number, number, number];
  }

  /**
   * Disk usage of the server directory.
   *
   * Uses the `df` command, which is the only portable way to get this
   * without extra native dependencies. Returns null when it cannot run.
   */
  private diskCache: { at: number; usedBytes: number } | null = null;
  private diskUsage(): { usedBytes: number; totalBytes: number } | null {
    const totalBytes = Number(process.env.KINGDACTYL_VPS_DISK_BYTES);
    if (!Number.isFinite(totalBytes) || totalBytes <= 0 || process.platform !== 'linux') return null;
    try {
      const now = Date.now();
      if (this.diskCache && now - this.diskCache.at < 60000) return { usedBytes: this.diskCache.usedBytes, totalBytes };
      const output = execFileSync('du', ['-sb', this.config.serverDir], { encoding: 'utf8', timeout: 2000 });
      const usedBytes = Number(output.trim().split(/\s+/)[0]);
      if (!Number.isFinite(usedBytes)) return null;
      this.diskCache = { at: now, usedBytes };
      return { usedBytes, totalBytes };
    } catch { return null; }
  }

  /** Returns the stored samples within a time range. */
  history(range: '5m' | '15m' | '1h' | '24h'): MetricPoint[] {
    const durations: Record<string, number> = {
      '5m': 5 * 60_000,
      '15m': 15 * 60_000,
      '1h': 60 * 60_000,
      '24h': 24 * 60 * 60_000,
    };
    const cutoff = Date.now() - (durations[range] ?? durations['15m'] ?? 15 * 60_000);
    return this.points.filter((point) => point.at >= cutoff);
  }

  /** The most recent snapshot. */
  latest(): PerformanceSnapshot {
    return {
      tps: this.lastTps,
      mspt: this.lastMspt,
      players: { online: null, joins: this.joinCount, leaves: this.leaveCount },
      resource: this.resourceUsage(),
      at: Date.now(),
    };
  }

  /**
   * Builds the server status from live process state.
   *
   * The version information comes from what the server printed while it
   * started, so it is the version that is really running.
   */
  status(maxPlayers: number | null, motd: string | null): ServerStatus {
    const state = this.controller.currentState;
    const version = this.versionInfo();

    return {
      state,
      minecraftVersion: version.minecraftVersion,
      software: version.software,
      javaVersion: version.javaVersion,
      pid: this.controller.processId,
      uptimeMs: this.controller.uptimeMs,
      connection: {
        host: this.config.publicHost,
        port: this.config.publicPort,
        configured: true,
        // The numeric address is shown next to the hostname so players can
        // connect even when the hostname does not resolve for them.
        ip: this.config.publicIp || null,
        address: this.config.publicIp
          ? `${this.config.publicIp}:${this.config.publicPort}`
          : `${this.config.publicHost}:${this.config.publicPort}`,
      },
      playerCount: null,
      maxPlayers,
      motd,
      versionName: version.versionName,
    };
  }

  /**
   * Reads the version information from the console output.
   *
   * The result is cached briefly so a dashboard refresh does not rescan the
   * whole console buffer every time.
   */
  private versionInfo(): ServerVersionInfo {
    const now = Date.now();
    if (this.cachedVersion && now - this.cachedVersion.at < 60_000) {
      return this.cachedVersion.info;
    }

    const lines = this.controller.getLines({ limit: 5000 }).map((line) => line.text);
    const parsed = parseServerVersion(lines);

    // The version the server reported at startup does not change while it
    // runs, so a value that was already seen is kept. Without this the
    // version disappears when the console is cleared.
    const previous = this.cachedVersion?.info;
    const info: ServerVersionInfo = {
      minecraftVersion: parsed.minecraftVersion ?? previous?.minecraftVersion ?? null,
      software: parsed.software ?? previous?.software ?? null,
      versionName: parsed.versionName ?? previous?.versionName ?? null,
      javaVersion: parsed.javaVersion ?? previous?.javaVersion ?? null,
    };

    this.cachedVersion = { at: now, info };
    return info;
  }
}

/**
 * Parses the reply to the `tps` command.
 *
 * The reply looks like: "TPS from last 1m, 5m, 15m: 20.0, 20.0, 20.0"
 * Paper wraps the numbers in colour codes, so they are stripped first.
 */
export function parseTps(output: string): [number, number, number] | null {
  const plain = stripAnsi(output);
  const match = /TPS from last 1m, 5m, 15m:\s*([\d.]+),\s*([\d.]+),\s*([\d.]+)/i.exec(plain);
  if (!match) return null;
  const values = [match[1], match[2], match[3]].map((value) => Number.parseFloat(value!));
  if (values.some((value) => !Number.isFinite(value))) return null;
  return values as [number, number, number];
}

/**
 * Parses the reply to the `mspt` command.
 *
 * The reply looks like:
 * "Server tick times (avg/min/max) from last 5s, 10s, 1m: 0.4/0.3/2.3, ..."
 * The panel shows the average of the last minute, which is the third group.
 */
export function parseMspt(output: string): number | null {
  const plain = stripAnsi(output);
  const groups = plain.match(/([\d.]+)\/([\d.]+)\/([\d.]+)/g);
  if (!groups || groups.length === 0) return null;

  const last = groups[groups.length - 1]!;
  const average = /([\d.]+)\//.exec(last)?.[1];
  const value = Number.parseFloat(average ?? '');
  return Number.isFinite(value) ? value : null;
}

/** Reads the total and used disk space of a path, using `df`. */
export function readDiskUsage(target: string): { usedBytes: number; totalBytes: number } | null {
  try {
    
    const output = execFileSync('df', ['-B1', '--output=size,used', target], { encoding: 'utf8' });
    const lines = output.trim().split('\n').slice(1);
    if (lines.length === 0) return null;
    const parts = lines[0]!.trim().split(/\s+/);
    const total = Number.parseInt(parts[0] ?? '', 10);
    const used = Number.parseInt(parts[1] ?? '', 10);
    if (!Number.isFinite(total) || !Number.isFinite(used)) return null;
    return { usedBytes: used, totalBytes: total };
  } catch {
    return null;
  }
}

/** Checks whether a path exists and is readable. */
export function pathExists(target: string): boolean {
  try {
    fs.accessSync(target, fs.constants.R_OK);
    return true;
  } catch {
    return false;
  }
}
