/**
 * KingDactyl shared contract.
 *
 * Every type here is consumed by both the backend (server/) and the
 * frontend (web/). It is the single source of truth for the REST and
 * WebSocket surfaces, so a change here is a change to both sides.
 */

// ---------------------------------------------------------------------------
// Roles and permissions
// ---------------------------------------------------------------------------

export const ROLES = [
  'owner',
  'co-owner',
  'ceo',
  'manager',
  'administrator',
  'admin',
  'moderator',
  'member',
] as const;
export type Role = (typeof ROLES)[number];

/**
 * Roles that may sign in to the panel at all.
 *
 * The lower ranks exist so staff can be recorded and given in-game ranks,
 * but they hold no panel sections, so they cannot reach any management
 * surface. They are refused at login with a clear reason.
 */
export const PANEL_ROLES = [
  'owner',
  'co-owner',
  'ceo',
  'manager',
  'administrator',
  'admin',
] as const;
export type PanelRole = (typeof PANEL_ROLES)[number];

/**
 * The management sections of the panel.
 *
 * A permission belongs to exactly one section. An account only reaches a
 * section when its role allows it and the account has that section
 * granted, so the owner can hand out access section by section.
 */
export const SECTIONS = [
  'server',
  'console',
  'files',
  'plugins',
  'config',
  'minecraft',
  'players',
  'performance',
  'backups',
  'tasks',
  'network',
  'permissions',
  'audit',
  'settings',
  'resources',
] as const;
export type Section = (typeof SECTIONS)[number];

/**
 * Permission strings are `<domain>:<action>`. The server enforces them in
 * `server/src/auth/permissions.ts`; the frontend only uses them to decide
 * whether to render a control.
 */
export const PERMISSIONS = [
  'server:view',
  'server:control',
  'server:console',
  'server:command',
  'files:view',
  'files:write',
  'files:delete',
  'plugins:view',
  'plugins:install',
  'plugins:remove',
  'config:view',
  'config:write',
  'players:view',
  'players:moderate',
  'players:op',
  'minecraft:manage',
  'performance:view',
  'backups:view',
  'backups:create',
  'backups:restore',
  'tasks:view',
  'tasks:manage',
  'network:view',
  'permissions:view',
  'permissions:manage',
  'audit:view',
  'settings:view',
  'settings:manage',
  'resources:lock',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export interface SessionUser {
  id: number;
  /** Immutable identifier of the account. Ownership is bound to this id. */
  accountId: string;
  username: string;
  role: Role;
  createdAt: string;
  lastLoginAt: string | null;
  /** True when the account is disabled and cannot sign in. */
  disabled?: boolean;
  /** Minecraft account linked to this panel account, when one is linked. */
  minecraftName?: string | null;
  minecraftUuid?: string | null;
  /** True when the account is automatically given operator rights. */
  autoOp?: boolean;
  /** True when this account holds the panel ownership binding. */
  isOwner?: boolean;
  /** The management sections this account may reach. */
  sections?: Section[];
  /** The permissions this account actually holds. */
  permissions?: Permission[];
}

// ---------------------------------------------------------------------------
// Server status and metrics
// ---------------------------------------------------------------------------

export type ServerState = 'online' | 'offline' | 'starting' | 'stopping' | 'crashed';

export interface ServerStatus {
  state: ServerState;
  /** Minecraft protocol version string, e.g. "26.3". Null when offline. */
  minecraftVersion: string | null;
  /** Server software, e.g. "Paper 26.3". Null when offline. */
  software: string | null;
  /** Java runtime version string reported by the JVM. Null when offline. */
  javaVersion: string | null;
  /** OS process id of the Minecraft JVM, null when offline. */
  pid: number | null;
  /** Milliseconds since the current process started. */
  uptimeMs: number | null;
  /** Public address players connect to. */
  connection: {
    host: string;
    port: number;
    /** Numeric address of the server, when it is known. */
    ip?: string | null;
    /** The address to give a player, numeric address first. */
    address?: string;
    /** True when the address came from the operator rather than being detected. */
    configured: boolean;
  };
  /** Number of players currently online, null when the metric is unavailable. */
  playerCount: number | null;
  maxPlayers: number | null;
  motd: string | null;
  versionName: string | null;
}

export interface ResourceUsage {
  /** Minecraft process CPU usage in percent of one core. */
  cpuPercent: number | null;
  /** Minecraft process resident memory in bytes. */
  memoryBytes: number | null;
  /** Minecraft process memory limit in bytes, from the JVM heap setting. */
  memoryLimitBytes: number | null;
  /** Resident memory of the whole host in bytes, when measurable. */
  hostMemoryUsedBytes: number | null;
  hostMemoryTotalBytes: number | null;
  /** Host load average over 1/5/15 minutes, when measurable. */
  loadAverage: [number, number, number] | null;
  /** Disk usage of the server directory, when measurable. */
  disk: { usedBytes: number; totalBytes: number } | null;
}

export interface PerformanceSnapshot {
  /** Ticks per second over the last 1, 5 and 15 minutes, when measurable. */
  tps: [number, number, number] | null;
  /** Milliseconds per tick, when measurable. */
  mspt: number | null;
  /** Player activity counts over the sampling window. */
  players: { online: number | null; joins: number; leaves: number } | null;
  resource: ResourceUsage;
  /** Unix millis when this snapshot was taken. */
  at: number;
}

export interface MetricPoint {
  at: number;
  cpuPercent: number | null;
  memoryBytes: number | null;
  tps: number | null;
  players: number | null;
}

// ---------------------------------------------------------------------------
// Console
// ---------------------------------------------------------------------------

export type ConsoleStream = 'stdout' | 'stderr' | 'system';

export interface ConsoleLine {
  /** Monotonic sequence number, used to fetch lines after a reconnect. */
  seq: number;
  at: number;
  stream: ConsoleStream;
  text: string;
  /**
   * True when the line was produced by the panel's own background checks
   * (status polling, player refreshes, ...) rather than by Minecraft or the
   * operator. The console hides these by default; they are still stored.
   */
  internal?: boolean;
}

/**
 * Minecraft log lines that indicate the server failed to start or hit a
 * fatal error. The console highlights these so an operator notices them
 * without reading the whole log.
 */
export interface StartupIssue {
  at: number;
  severity: 'error' | 'warning';
  message: string;
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

export interface FileEntry {
  name: string;
  /** Path relative to the server root, using forward slashes. */
  path: string;
  type: 'file' | 'directory' | 'symlink';
  size: number;
  modifiedAt: string;
  /** Present for symlinks: the raw link target. */
  linkTarget?: string;
}

export interface FileListing {
  path: string;
  entries: FileEntry[];
}

export interface FileContent {
  path: string;
  content: string;
  size: number;
  modifiedAt: string;
  /** Detected language for syntax highlighting. */
  language: 'yaml' | 'json' | 'properties' | 'text' | 'unknown';
  /** True when the file exceeds the editor size limit and was truncated. */
  truncated: boolean;
}

// ---------------------------------------------------------------------------
// Plugins
// ---------------------------------------------------------------------------

export type PluginSource = 'modrinth' | 'curseforge' | 'local';

export interface PluginProject {
  id: string;
  source: PluginSource;
  slug: string;
  title: string;
  description: string;
  iconUrl: string | null;
  author: string;
  categories: string[];
  /** Minecraft versions this project supports, newest first. */
  gameVersions: string[];
  /** Loaders this project supports, e.g. ["paper"]. */
  loaders: string[];
  downloads: number;
  /** True when a compatible version is already installed. */
  installed: boolean;
  /** Version currently installed, null when not installed. */
  installedVersion: string | null;
  /** Newest compatible version available, null when none is compatible. */
  latestCompatibleVersion: string | null;
  /** True when a newer compatible version exists than the installed one. */
  updateAvailable: boolean;
  /** Ids of plugins this project depends on. */
  dependencies: { id: string; type: 'required' | 'optional' | 'embedded' }[];
  dateModified: string | null;
}

export interface PluginVersion {
  id: string;
  projectId: string;
  versionNumber: string;
  name: string;
  /** Direct download URL, when the source exposes one without auth. */
  downloadUrl: string | null;
  fileName: string;
  size: number;
  sha512: string | null;
  sha1: string | null;
  md5: string | null;
  gameVersions: string[];
  loaders: string[];
  publishedAt: string;
  /** Dependencies declared by this version. */
  dependencies: { projectId: string; versionId: string | null; type: 'required' | 'optional' | 'embedded' }[];
}

export interface InstalledPlugin {
  running?: boolean | null;
  /** Plugin file name, e.g. "LuckPerms.jar". */
  fileName: string;
  /** Plugin name as declared in its plugin.yml, when readable. */
  name: string | null;
  version: string | null;
  main: string | null;
  /** False when the file is present but disabled via a prefixed name. */
  enabled: boolean;
  size: number;
  modifiedAt: string;
  /** Set when this plugin was installed through KingDactyl. */
  source: PluginSource | null;
  projectSlug: string | null;
  /** True when the plugin requires a server restart to take effect. */
  restartRequired: boolean;
}

export interface PluginInstallation {
  id: number;
  fileName: string;
  projectSlug: string | null;
  source: PluginSource;
  version: string | null;
  action: 'install' | 'update' | 'remove' | 'enable' | 'disable';
  actor: string;
  createdAt: string;
  success: boolean;
  message: string | null;
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

export interface ConfigFileDescriptor {
  /** Stable identifier used in the API path, e.g. "server-properties". */
  id: string;
  /** Path relative to the server root. */
  path: string;
  label: string;
  format: 'properties' | 'yaml' | 'json';
  /** True when editing this file requires a server restart to take effect. */
  restartRequired: boolean;
  description: string;
}

export interface ConfigField {
  key: string;
  label: string;
  type: 'string' | 'number' | 'boolean' | 'enum' | 'text';
  value: string | number | boolean;
  description?: string;
  options?: string[];
  min?: number;
  max?: number;
  /** Advanced fields are collapsed by default. */
  advanced?: boolean;
  /** Changing this field requires a server restart. */
  restartRequired?: boolean;
}

export interface ConfigSchema {
  descriptor: ConfigFileDescriptor;
  fields: ConfigField[];
}

export interface ConfigSaveResult {
  path: string;
  /** Whether a restart is needed for the change to apply. */
  restartRequired: boolean;
  /** Backup that was written before the change, relative path. */
  backupPath: string;
  /** Validation warnings that did not block the save. */
  warnings: string[];
  /** False when the submitted values were already the ones in the file. */
  changed: boolean;
}

// ---------------------------------------------------------------------------
// Players
// ---------------------------------------------------------------------------

export interface PlayerSummary {
  name: string;
  uuid: string | null;
  online: boolean;
  /** Player's world name when online. */
  world: string | null;
  /** Player's current world position when online. */
  position: { x: number; y: number; z: number } | null;
  /** Ping in milliseconds when online. */
  ping: number | null;
  /** Whether the player is a server operator. */
  op: boolean;
  /** Whitelisted state. */
  whitelisted: boolean;
  /** Banned state. */
  banned: boolean;
  firstSeen: string | null;
  lastSeen: string | null;
}

export interface PlayerHistoryEntry {
  id: number;
  playerName: string;
  action: 'join' | 'leave' | 'kick' | 'ban' | 'unban' | 'whitelist' | 'unwhitelist' | 'op' | 'deop';
  detail: string | null;
  actor: string;
  at: string;
}

export interface WhitelistEntry {
  name: string;
  addedAt: string | null;
}

export interface BanEntry {
  name: string;
  reason: string | null;
  bannedAt: string | null;
  source: string | null;
  expiresAt: string | null;
}

// ---------------------------------------------------------------------------
// Backups
// ---------------------------------------------------------------------------

export interface Backup {
  id: string;
  fileName: string;
  /** Size of the archive in bytes. */
  size: number;
  createdAt: string;
  /** 'manual' or 'scheduled'. */
  origin: 'manual' | 'scheduled';
  /** True when the backup includes world data. */
  includesWorlds: boolean;
  /** SHA-256 of the archive. */
  checksum: string | null;
  /** Seconds the backup took to create. */
  durationSeconds: number | null;
}

export interface BackupList {
  backups: Backup[];
  /** Total bytes used by stored backups. */
  totalSize: number;
  /** Configured retention in days. */
  retentionDays: number;
}

// ---------------------------------------------------------------------------
// Scheduled tasks
// ---------------------------------------------------------------------------

export type TaskType = 'backup' | 'command' | 'restart' | 'announcement';

export interface ScheduledTask {
  id: number;
  name: string;
  type: TaskType;
  /** Cron expression, five fields. */
  schedule: string;
  /** Human-readable timezone the schedule is evaluated in. */
  timezone: string;
  enabled: boolean;
  /** Command to run, for command and announcement tasks. */
  command: string | null;
  /** Minutes before execution to send a warning, e.g. [15, 5, 1]. */
  warningMinutes: number[];
  lastRunAt: string | null;
  lastStatus: 'success' | 'failed' | 'skipped' | null;
  lastMessage: string | null;
  nextRunAt: string | null;
  createdAt: string;
}

export interface TaskRun {
  id: number;
  taskId: number;
  taskName: string;
  startedAt: string;
  finishedAt: string | null;
  status: 'running' | 'success' | 'failed';
  output: string | null;
}

// ---------------------------------------------------------------------------
// Audit log
// ---------------------------------------------------------------------------

export interface AuditEntry {
  id: number;
  at: string;
  actor: string;
  action: string;
  target: string | null;
  metadata: Record<string, unknown> | null;
  ip: string | null;
}

// ---------------------------------------------------------------------------
// Network
// ---------------------------------------------------------------------------

export interface NetworkInfo {
  /** Publicly reachable Minecraft address. */
  minecraft: {
    host: string;
    port: number;
    /** Numeric address of the server, when it is known. */
    ip?: string | null;
    /** The address to give a player, numeric address first. */
    address?: string;
    reachable: boolean;
    checkedAt: string;
  };
  /** HTTP/HTTPS address of the KingDactyl panel itself. */
  panel: { url: string; secure: boolean } | null;
  /** Ports the process is listening on, when measurable. */
  listeners: { port: number; protocol: 'tcp' | 'udp'; address: string }[];
  /** Whether outbound HTTPS to the plugin marketplaces works. */
  marketplace: { modrinth: boolean; curseforge: boolean };
}

// ---------------------------------------------------------------------------
// API envelope
// ---------------------------------------------------------------------------

export interface ApiError {
  error: string;
  message: string;
  /** Field-level validation details. */
  details?: Record<string, string>;
}

export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}
