/**
 * Re-exports of the shared server contract plus the few shapes that the REST
 * API documents but that the contract file does not model.
 *
 * Everything here is derived from `server/src/contract.ts` or `docs/API.md`;
 * nothing is invented.
 */

export type {
  ApiError as ApiErrorPayload,
  AuditEntry,
  Backup,
  BackupList,
  ConfigField,
  ConfigFileDescriptor,
  ConfigSaveResult,
  ConfigSchema,
  ConsoleLine,
  ConsoleStream,
  FileContent,
  FileEntry,
  FileListing,
  InstalledPlugin,
  MetricPoint,
  NetworkInfo,
  Paginated,
  PerformanceSnapshot,
  Permission,
  PlayerHistoryEntry,
  PlayerSummary,
  PluginInstallation,
  PluginProject,
  PluginSource,
  PluginVersion,
  ResourceUsage,
  Role,
  ScheduledTask,
  Section,
  ServerState,
  ServerStatus,
  SessionUser,
  StartupIssue,
  TaskRun,
  TaskType,
  WhitelistEntry,
  BanEntry,
} from '@contract';

export { PERMISSIONS, ROLES, SECTIONS } from '@contract';

import type {
  AuditEntry,
  ConsoleLine,
  FileEntry,
  InstalledPlugin,
  Paginated,
  Permission,
  PlayerHistoryEntry,
  PlayerSummary,
  PluginInstallation,
  PluginProject,
  PluginVersion,
  ScheduledTask,
  Section,
  SessionUser,
  StartupIssue,
  TaskRun,
  WhitelistEntry,
} from '@contract';

/* ------------------------------------------------------------------ */
/* Authentication                                                      */
/* ------------------------------------------------------------------ */

export interface MeResponse {
  user: SessionUser;
  permissions: Permission[];
}

export interface LoginResponse {
  user: SessionUser;
}

/**
 * `GET /api/auth/sessions` is documented without a payload shape. The panel
 * renders whatever identifier, address and timestamp fields the backend
 * provides and tolerates the rest.
 */
export interface AuthSession {
  id: number | string;
  ip?: string | null;
  userAgent?: string | null;
  createdAt?: string | null;
  lastSeenAt?: string | null;
  current?: boolean;
}

/* ------------------------------------------------------------------ */
/* Permissions                                                         */
/* ------------------------------------------------------------------ */

export interface PanelUser {
  id: number | string;
  /** Immutable account identifier. Ownership is bound to this id. */
  accountId?: string;
  username: string;
  role: string;
  createdAt?: string | null;
  lastLoginAt?: string | null;
  /** True when the account is disabled and cannot sign in. */
  disabled?: boolean;
  /** True when the account holds the panel ownership binding. */
  isOwner?: boolean;
  minecraftUuid?: string | null;
  autoOp?: boolean;
  permissions?: Permission[];
  /** The management sections this account may reach. */
  sections?: Section[];
}

/* ------------------------------------------------------------------ */
/* Resource locks                                                      */
/* ------------------------------------------------------------------ */

export interface ResourceLock {
  id: number;
  path: string;
  kind: 'file' | 'plugin' | 'config';
  reason: string | null;
  lockedBy: string;
  createdAt: string;
}

export interface LocksResponse {
  locks: ResourceLock[];
  pluginFiles: string[];
}

/* ------------------------------------------------------------------ */
/* Plugin updates                                                      */
/* ------------------------------------------------------------------ */

export interface PluginUpdateCandidate {
  fileName: string;
  name: string | null;
  installedVersion: string | null;
  source: string;
  projectId: string;
  projectSlug: string | null;
  availableVersion: string | null;
  availableVersionId: string | null;
  updateAvailable: boolean;
  serverGameVersion: string | null;
  blockedReason: string | null;
}

export interface PluginUpdateResult {
  fileName: string;
  fromVersion: string | null;
  toVersion: string;
  backupPath: string;
  restartRequired: boolean;
}

export interface PluginBackupEntry {
  id: number;
  fileName: string;
  backupPath: string;
  version: string | null;
  source: string | null;
  reason: string | null;
  createdAt: string;
  actor: string;
}

/* ------------------------------------------------------------------ */
/* Database                                                            */
/* ------------------------------------------------------------------ */

export interface DatabaseStatus {
  engine: string;
  file: string;
  sizeBytes: number;
  integrity: string;
  tables: { name: string; rows: number }[];
  allocation: {
    configured: boolean;
    recordsInAllocation: boolean;
    message: string;
  };
  snapshots: { file: string; createdAt: string; size: number }[];
}

/* ------------------------------------------------------------------ */
/* Minecraft management                                               */
/* ------------------------------------------------------------------ */

export interface MinecraftManagementResponse {
  motd: { motd: string; file: string; restartRequired: boolean };
  liveMotd: string | null;
  ops: { uuid: string; name: string; level: number }[];
  muteProvider: string | null;
  serverIcon: boolean;
  publicHost: string;
  publicPort: number;
  publicIp: string | null;
  address: string;
  owner: {
    accountId: string;
    username: string;
    minecraftUuid: string | null;
    autoOp: boolean;
  } | null;
}

export interface InventoryResponse {
  raw: string;
  items: { slot: number; item: string; count: number }[];
}

export interface BrandResponse {
  youtube?: string | null;
  logo: string | null;
  panelName: string;
}

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

/**
 * `GET /api/settings` returns "non-secret panel settings" without a schema.
 * The panel therefore renders the object generically and only edits scalar
 * fields it recognises.
 */
export type PanelSettings = Record<string, unknown>;

/* ------------------------------------------------------------------ */
/* Configuration                                                       */
/* ------------------------------------------------------------------ */

export interface ConfigBackup {
  path: string;
  createdAt?: string | null;
  size?: number | null;
}

/* ------------------------------------------------------------------ */
/* Endpoint payloads                                                   */
/* ------------------------------------------------------------------ */

export interface ConsoleLogsResponse {
  lines: ConsoleLine[];
  lastSeq: number;
}

export interface ConsoleHistoryResponse {
  lines: ConsoleLine[];
  lastSeq: number;
}

export interface StartupIssuesResponse {
  issues: StartupIssue[];
}

export interface FilesSearchResponse {
  results: FileEntry[];
}

export interface PluginSearchResponse {
  projects: PluginProject[];
  total: number;
}

export interface PluginVersionsResponse {
  versions: PluginVersion[];
}

export interface PluginInstallResponse {
  installed: string[];
  restartRequired: boolean;
}

export interface PluginHistoryResponse {
  installations: PluginInstallation[];
}

export interface PluginInstalledResponse {
  plugins: InstalledPlugin[];
}

export interface ConfigListResponse {
  files: import('@contract').ConfigFileDescriptor[];
}

export interface ConfigBackupsResponse {
  backups: ConfigBackup[];
}

export interface PlayersResponse {
  players: PlayerSummary[];
  online: number;
}

export interface PlayerDetailResponse extends PlayerSummary {
  history?: PlayerHistoryEntry[];
}

export interface PlayerHistoryResponse {
  entries: PlayerHistoryEntry[];
}

export interface WhitelistResponse {
  entries: WhitelistEntry[];
}

export interface TasksResponse {
  tasks: ScheduledTask[];
}

export interface TaskRunsResponse {
  runs: TaskRun[];
}

export interface AuditResponse extends Paginated<AuditEntry> {}

export interface UsersResponse {
  users: import('./types').PanelUser[];
}

export interface HealthResponse {
  status: string;
  version: string;
  uptimeSeconds: number;
}
