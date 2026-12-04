import { randomBytes } from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';

/**
 * Central runtime configuration.
 *
 * Every value comes from the environment so nothing sensitive is ever
 * committed to the repository. `loadConfig` is called once at startup and
 * the resulting object is treated as immutable.
 */
export interface Config {
  /** Address the KingDactyl HTTP server binds to. */
  host: string;
  port: number;
  /** Directory holding panel state: SQLite database, backups, logs. */
  dataDir: string;
  /** Path to the panel SQLite database file. */
  databaseFile: string;
  /**
   * Connection string of the hosted database allocation, when one is
   * configured. The panel reports this allocation in its database status so
   * the owner can see whether the records still live in the local file.
   */
  databaseUrl: string | null;
  /**
   * Absolute path of the Minecraft server directory. Every file-manager and
   * configuration operation is confined to this directory.
   */
  serverDir: string;
  /** Path of the server jar, relative to serverDir. */
  jarName: string;
  /** Java executable used to launch the server. */
  javaBin: string;
  /** Extra JVM flags inserted before the jar argument. */
  javaArgs: string[];
  /** JVM memory options, e.g. ["-Xms4G", "-Xmx4G"]. */
  javaMemory: string[];
  /** Working directory for the Minecraft process. */
  serverWorkingDir: string;
  /** Public host players connect to. */
  publicHost: string;
  /**
   * Numeric public address of the Minecraft server, e.g. "203.0.113.10".
   *
   * Some players cannot resolve or reach the hosting hostname, so the
   * numeric address is shown as well. It is display only: the allocation
   * and the port never change because of it.
   */
  publicIp: string;
  /** Public TCP port players connect to. */
  publicPort: number;
  /** Public HTTPS address of the panel, when it sits behind a proxy. */
  panelUrl: string;
  /** Secret used to sign session cookies and WebSocket handshakes. */
  sessionSecret: string;
  /** How long a login session stays valid, in hours. */
  sessionHours: number;
  /** Trust X-Forwarded-* headers (only enable behind a known reverse proxy). */
  trustProxy: boolean;
  /** Modrinth requires a descriptive User-Agent. */
  modrinthUserAgent: string;
  /** CurseForge API key. CurseForge is disabled when this is empty. */
  curseforgeApiKey: string;
  /** Directory where backups are written. */
  backupDir: string;
  /** How many days of backups to keep. */
  backupRetentionDays: number;
  /** Maximum bytes backups may occupy before retention pruning runs. */
  backupMaxBytes: number;
  /** Timezone the scheduler evaluates cron expressions in. */
  timezone: string;
  /** Username created on first boot when no users exist. */
  bootstrapUser: string;
  /** Password for the bootstrap user. Only used when the database is empty. */
  bootstrapPassword: string;
  /** How many log lines the console keeps in memory. */
  consoleBufferSize: number;
  /** How often performance samples are taken, in milliseconds. */
  metricsIntervalMs: number;
  /** How many performance samples are retained for graphs. */
  metricsRetention: number;
}

function envStr(key: string, fallback: string): string {
  const value = process.env[key];
  return value === undefined || value === '' ? fallback : value;
}

function envInt(key: string, fallback: number): number {
  const raw = process.env[key];
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) {
    throw new Error(`${key} must be an integer, received "${raw}"`);
  }
  return parsed;
}

function envBool(key: string, fallback: boolean): boolean {
  const raw = process.env[key];
  if (raw === undefined || raw === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(raw.toLowerCase());
}

function envList(key: string, fallback: string[]): string[] {
  const raw = process.env[key];
  if (raw === undefined || raw === '') return fallback;
  return raw
    .split(/\s+/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export function loadConfig(): Config {
  const dataDir = path.resolve(envStr('KINGDACTYL_DATA_DIR', './data'));
  const serverDir = path.resolve(envStr('KINGDACTYL_SERVER_DIR', './server'));

  fs.mkdirSync(dataDir, { recursive: true });

  let sessionSecret = process.env.KINGDACTYL_SESSION_SECRET;
  if (!sessionSecret) {
    // A generated secret keeps development usable, but every restart then
    // invalidates existing sessions. Production must set the variable.
    sessionSecret = randomBytes(32).toString('hex');
    if (process.env.NODE_ENV === 'production') {
      throw new Error(
        'KINGDACTYL_SESSION_SECRET is required in production. Generate one with: openssl rand -hex 32',
      );
    }
  }

  const config: Config = {
    host: envStr('KINGDACTYL_HOST', '127.0.0.1'),
    port: envInt('KINGDACTYL_PORT', 8080),
    dataDir,
    databaseFile: path.resolve(envStr('KINGDACTYL_DATABASE_FILE', path.join(dataDir, 'kingdactyl.db'))),
    databaseUrl: envStr('KINGDACTYL_DATABASE_URL', '') || null,
    serverDir,
    jarName: envStr('KINGDACTYL_JAR', 'paper.jar'),
    javaBin: envStr('KINGDACTYL_JAVA_BIN', 'java'),
    javaArgs: envList('KINGDACTYL_JAVA_ARGS', [
      '-XX:+UseG1GC',
      '-XX:+ParallelRefProcEnabled',
      '-XX:MaxGCPauseMillis=200',
      '-XX:+UnlockExperimentalVMOptions',
      '-XX:+DisableExplicitGC',
      '-XX:+AlwaysPreTouch',
      '-XX:G1NewSizePercent=30',
      '-XX:G1MaxNewSizePercent=40',
      '-XX:G1HeapRegionSize=8M',
      '-XX:G1ReservePercent=20',
      '-XX:G1HeapWastePercent=5',
      '-XX:G1MixedGCCountTarget=4',
      '-XX:InitiatingHeapOccupancyPercent=15',
      '-XX:G1MixedGCLiveThresholdPercent=90',
      '-XX:G1RSetUpdatingPauseTimePercent=5',
      '-XX:SurvivorRatio=32',
      '-XX:+PerfDisableSharedMem',
      '-XX:MaxTenuringThreshold=1',
      '-Dusing.aikars.flags=https://mcflags.emc.gs',
      '-Dfile.encoding=UTF-8',
    ]),
    javaMemory: envList('KINGDACTYL_JAVA_MEMORY', ['-Xms2G', '-Xmx4G']),
    serverWorkingDir: path.resolve(envStr('KINGDACTYL_SERVER_WORKING_DIR', serverDir)),
    publicHost: envStr('KINGDACTYL_PUBLIC_HOST', 'localhost'),
    publicIp: envStr('KINGDACTYL_PUBLIC_IP', ''),
    publicPort: envInt('KINGDACTYL_PUBLIC_PORT', 25565),
    panelUrl: envStr('KINGDACTYL_PANEL_URL', ''),
    sessionSecret,
    sessionHours: envInt('KINGDACTYL_SESSION_HOURS', 12),
    trustProxy: envBool('KINGDACTYL_TRUST_PROXY', false),
    modrinthUserAgent: envStr(
      'KINGDACTYL_MODRINTH_USER_AGENT',
      'KingDactyl/1.0 (private Minecraft management panel)',
    ),
    curseforgeApiKey: envStr('KINGDACTYL_CURSEFORGE_API_KEY', ''),
    backupDir: path.resolve(envStr('KINGDACTYL_BACKUP_DIR', path.join(dataDir, 'backups'))),
    backupRetentionDays: envInt('KINGDACTYL_BACKUP_RETENTION_DAYS', 14),
    backupMaxBytes: envInt('KINGDACTYL_BACKUP_MAX_BYTES', 25 * 1024 * 1024 * 1024),
    timezone: envStr('KINGDACTYL_TIMEZONE', 'UTC'),
    bootstrapUser: envStr('KINGDACTYL_BOOTSTRAP_USER', 'owner'),
    bootstrapPassword: envStr('KINGDACTYL_BOOTSTRAP_PASSWORD', ''),
    consoleBufferSize: envInt('KINGDACTYL_CONSOLE_BUFFER_SIZE', 5000),
    metricsIntervalMs: envInt('KINGDACTYL_METRICS_INTERVAL_MS', 5000),
    metricsRetention: envInt('KINGDACTYL_METRICS_RETENTION', 720),
  };

  fs.mkdirSync(config.backupDir, { recursive: true });
  return config;
}
