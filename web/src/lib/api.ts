import type {
  AuditEntry,
  AuditResponse,
  AuthSession,
  Backup,
  BackupList,
  BrandResponse,
  ConfigBackupsResponse,
  ConfigListResponse,
  ConfigSaveResult,
  ConfigSchema,
  ConsoleHistoryResponse,
  ConsoleLogsResponse,
  FileContent,
  FileListing,
  FilesSearchResponse,
  HealthResponse,
  InventoryResponse,
  LoginResponse,
  MeResponse,
  MetricPoint,
  MinecraftManagementResponse,
  NetworkInfo,
  Paginated,
  PanelSettings,
  PanelUser,
  PerformanceSnapshot,
  PlayerDetailResponse,
  PlayerHistoryResponse,
  PlayersResponse,
  PluginHistoryResponse,
  PluginInstallResponse,
  PluginInstalledResponse,
  PluginSearchResponse,
  PluginSource,
  PluginVersionsResponse,
  ScheduledTask,
  ServerStatus,
  StartupIssuesResponse,
  TaskRunsResponse,
  TasksResponse,
  UsersResponse,
  WhitelistResponse,
  DatabaseStatus,
  LocksResponse,
  PluginBackupEntry,
  PluginUpdateCandidate,
  PluginUpdateResult,
} from './types';
import type { Role } from '@contract';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: Record<string, string> | undefined;

  constructor(status: number, code: string, message: string, details?: Record<string, string>) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const BASE = '/api';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${BASE}${path}`, {
      credentials: 'include',
      headers: init?.body instanceof FormData ? undefined : { 'Content-Type': 'application/json' },
      ...init,
    });
  } catch {
    throw new ApiError(0, 'network_error', 'Unable to reach the KingDactyl API.');
  }

  if (!response.ok) {
    let code = 'error';
    let message = `Request failed with status ${response.status}.`;
    let details: Record<string, string> | undefined;
    try {
      const body = (await response.json()) as {
        error?: string;
        message?: string;
        details?: Record<string, string>;
      };
      if (body.error) code = body.error;
      if (body.message) message = body.message;
      if (body.details) details = body.details;
    } catch {
      /* non-JSON error body */
    }
    throw new ApiError(response.status, code, message, details);
  }

  if (response.status === 204) return undefined as T;
  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) return (await response.json()) as T;
  return (await response.text()) as unknown as T;
}

function query(params: Record<string, string | number | undefined | null>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

/* ------------------------------------------------------------------ */
/* Authentication                                                      */
/* ------------------------------------------------------------------ */

export const auth = {
  login: (username: string, password: string) =>
    request<LoginResponse>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  logout: () => request<void>('/auth/logout', { method: 'POST' }),
  me: () => request<MeResponse>('/auth/me'),
  /** Changes the signed-in account's own username and password. */
  updateMe: (payload: { username?: string; password?: string }) =>
    request<MeResponse>('/auth/me', { method: 'PATCH', body: JSON.stringify(payload) }),
  sessions: () => request<AuthSession[] | { sessions: AuthSession[] }>('/auth/sessions'),
  revokeSession: (id: number | string) =>
    request<void>(`/auth/sessions/${encodeURIComponent(String(id))}`, { method: 'DELETE' }),
};

/* ------------------------------------------------------------------ */
/* Server                                                              */
/* ------------------------------------------------------------------ */

export const server = {
  status: () => request<ServerStatus>('/server/status'),
  start: () => request<{ ok: boolean }>('/server/start', { method: 'POST' }),
  stop: (force = false) =>
    request<{ ok: boolean }>('/server/stop', { method: 'POST', body: JSON.stringify({ force }) }),
  restart: () => request<{ ok: boolean }>('/server/restart', { method: 'POST' }),
  metrics: (range: '5m' | '15m' | '1h' | '24h') =>
    request<{ points: MetricPoint[] }>(`/server/metrics${query({ range })}`),
  performance: () => request<PerformanceSnapshot>('/server/performance'),
};

/* ------------------------------------------------------------------ */
/* Console                                                             */
/* ------------------------------------------------------------------ */

export const consoleApi = {
  logs: (after: number, limit: number, filter: string) =>
    request<ConsoleLogsResponse>(`/console/logs${query({ after, limit, filter })}`),
  command: (command: string) =>
    request<void>('/console/command', { method: 'POST', body: JSON.stringify({ command }) }),
  clear: () => request<void>('/console/clear', { method: 'POST' }),
  issues: () => request<StartupIssuesResponse>('/console/issues'),
  async export(): Promise<Blob> {
    const response = await fetch(`${BASE}/console/export`, { credentials: 'include' });
    if (!response.ok) throw new ApiError(response.status, 'export_failed', 'Console export failed.');
    return await response.blob();
  },
};

/* ------------------------------------------------------------------ */
/* Files                                                               */
/* ------------------------------------------------------------------ */

export const files = {
  list: (path: string) => request<FileListing>(`/files/list${query({ path })}`),
  read: (path: string) => request<FileContent>(`/files/read${query({ path })}`),
  write: (path: string, content: string) =>
    request<unknown>('/files/write', { method: 'PUT', body: JSON.stringify({ path, content }) }),
  mkdir: (path: string) =>
    request<unknown>('/files/mkdir', { method: 'POST', body: JSON.stringify({ path }) }),
  rename: (from: string, to: string) =>
    request<unknown>('/files/rename', { method: 'POST', body: JSON.stringify({ from, to }) }),
  move: (from: string, to: string) =>
    request<unknown>('/files/move', { method: 'POST', body: JSON.stringify({ from, to }) }),
  remove: (path: string) => request<unknown>(`/files/delete${query({ path })}`, { method: 'DELETE' }),
  search: (q: string, path: string) => request<FilesSearchResponse>(`/files/search${query({ q, path })}`),
  extract: (archive: string, target: string) =>
    request<unknown>('/files/extract', { method: 'POST', body: JSON.stringify({ archive, target }) }),
  upload: (file: File, path: string) => {
    const form = new FormData();
    form.append('file', file);
    form.append('path', path);
    return request<unknown>('/files/upload', { method: 'POST', body: form });
  },
  downloadUrl: (path: string) => `${BASE}/files/download${query({ path })}`,
};

/* ------------------------------------------------------------------ */
/* Plugins                                                             */
/* ------------------------------------------------------------------ */

export interface PluginSearchParams {
  query?: string;
  source?: PluginSource;
  gameVersion?: string;
  loader?: string;
  page?: number;
  limit?: number;
}

export const plugins = {
  search: (params: PluginSearchParams) =>
    request<PluginSearchResponse>(`/plugins/search${query({ ...params })}`),
  gameVersions: () => request<{ versions: string[] }>('/plugins/game-versions'),
  installed: () => request<PluginInstalledResponse>('/plugins/installed'),
  versions: (source: PluginSource, projectId: string) =>
    request<PluginVersionsResponse>(`/plugins/versions${query({ source, projectId })}`),
  install: (source: PluginSource, projectId: string, versionId: string, projectSlug?: string) =>
    request<PluginInstallResponse>('/plugins/install', {
      method: 'POST',
      body: JSON.stringify({ source, projectId, versionId, projectSlug }),
    }),
  upload: (file: File, overwrite = false) => {
    const form = new FormData();
    form.append('file', file);
    form.append('overwrite',String(overwrite));
    return request<unknown>('/plugins/upload', { method: 'POST', body: form });
  },
  enable: (fileName: string) =>
    request<unknown>(`/plugins/${encodeURIComponent(fileName)}/enable`, { method: 'POST' }),
  disable: (fileName: string) =>
    request<unknown>(`/plugins/${encodeURIComponent(fileName)}/disable`, { method: 'POST' }),
  remove: (fileName: string) =>
    request<unknown>(`/plugins/${encodeURIComponent(fileName)}`, { method: 'DELETE' }),
  history: () => request<PluginHistoryResponse>('/plugins/history'),
  /** Checks every installed plugin for a newer compatible version. */
  updates: () => request<{ updates: PluginUpdateCandidate[] }>('/plugins/updates'),
  /** Applies one update. The old jar is backed up first. */
  applyUpdate: (fileName: string, versionId: string) =>
    request<{ ok: boolean } & PluginUpdateResult>('/plugins/updates', {
      method: 'POST',
      body: JSON.stringify({ fileName, versionId }),
    }),
  /** The backups of plugin jars that were replaced. */
  backups: () => request<{ backups: PluginBackupEntry[] }>('/plugins/backups'),
  /** Restores a plugin jar from a backup. */
  rollback: (backupId: number) =>
    request<{ ok: boolean; fileName: string; version: string | null }>('/plugins/rollback', {
      method: 'POST',
      body: JSON.stringify({ backupId }),
    }),
};

/* ------------------------------------------------------------------ */
/* Resource locks                                                      */
/* ------------------------------------------------------------------ */

export const locks = {
  list: () => request<LocksResponse>('/locks'),
  create: (path: string, kind: 'file' | 'plugin' | 'config', reason?: string) =>
    request<{ ok: boolean }>('/locks', {
      method: 'POST',
      body: JSON.stringify({ path, kind, reason }),
    }),
  remove: (path: string) =>
    request<{ ok: boolean }>(`/locks${query({ path })}`, { method: 'DELETE' }),
  /** Revokes every session of an account after a confirmed violation. */
  revokeSessions: (accountId: string, reason?: string) =>
    request<{ ok: boolean; revoked: number }>('/security/revoke-sessions', {
      method: 'POST',
      body: JSON.stringify({ accountId, reason }),
    }),
};

/* ------------------------------------------------------------------ */
/* Database                                                            */
/* ------------------------------------------------------------------ */

export const database = {
  status: () => request<DatabaseStatus>('/database'),
  exportUrl: () => `${BASE}/database/export`,
  import: (snapshot: unknown) =>
    request<{ ok: boolean; tables: number; rows: number; undoSnapshot: string }>(
      '/database/import',
      { method: 'POST', body: JSON.stringify({ snapshot }) },
    ),
  recover: (file?: string) =>
    request<{ ok: boolean; tables: number; rows: number; recoveredFrom: string }>(
      '/database/recover',
      { method: 'POST', body: JSON.stringify(file ? { file } : {}) },
    ),
};

/* ------------------------------------------------------------------ */
/* Configuration                                                       */
/* ------------------------------------------------------------------ */

export const config = {
  list: () => request<ConfigListResponse>('/config/list'),
  schema: (id: string) => request<ConfigSchema>(`/config/${encodeURIComponent(id)}`),
  save: (id: string, values: Record<string, string>) =>
    request<ConfigSaveResult>(`/config/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify({ values }),
    }),
  backups: () => request<ConfigBackupsResponse>('/config/backups'),
};

/* ------------------------------------------------------------------ */
/* Players                                                             */
/* ------------------------------------------------------------------ */

export const players = {
  list: () => request<PlayersResponse>('/players'),
  detail: (name: string) => request<PlayerDetailResponse>(`/players/${encodeURIComponent(name)}`),
  history: (name: string) =>
    request<PlayerHistoryResponse>(`/players/${encodeURIComponent(name)}/history`),
  kick: (name: string, reason: string) =>
    request<unknown>(`/players/${encodeURIComponent(name)}/kick`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  ban: (name: string, reason: string, durationMinutes?: number) =>
    request<unknown>(`/players/${encodeURIComponent(name)}/ban`, {
      method: 'POST',
      body: JSON.stringify({ reason, durationMinutes }),
    }),
  unban: (name: string) =>
    request<unknown>(`/players/${encodeURIComponent(name)}/unban`, { method: 'POST' }),
  whitelist: () => request<WhitelistResponse>('/players/whitelist'),
  addWhitelist: (name: string) =>
    request<unknown>('/players/whitelist', { method: 'POST', body: JSON.stringify({ name }) }),
  removeWhitelist: (name: string) =>
    request<unknown>(`/players/whitelist/${encodeURIComponent(name)}`, { method: 'DELETE' }),
  ops: () => request<WhitelistResponse>('/players/ops'),
  addOp: (name: string) =>
    request<unknown>('/players/ops', { method: 'POST', body: JSON.stringify({ name }) }),
  removeOp: (name: string) =>
    request<unknown>(`/players/ops/${encodeURIComponent(name)}`, { method: 'DELETE' }),
  announce: (message: string) =>
    request<unknown>('/players/announce', { method: 'POST', body: JSON.stringify({ message }) }),
};

/* ------------------------------------------------------------------ */
/* Backups                                                             */
/* ------------------------------------------------------------------ */

export const backups = {
  list: () => request<BackupList>('/backups'),
  create: () => request<Backup>('/backups', { method: 'POST' }),
  restore: (id: string) =>
    request<unknown>(`/backups/${encodeURIComponent(id)}/restore`, { method: 'POST' }),
  remove: (id: string) => request<unknown>(`/backups/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  downloadUrl: (id: string) => `${BASE}/backups/${encodeURIComponent(id)}/download`,
};

/* ------------------------------------------------------------------ */
/* Scheduled tasks                                                     */
/* ------------------------------------------------------------------ */

export interface TaskPayload {
  name: string;
  type: ScheduledTask['type'];
  schedule: string;
  timezone: string;
  command?: string | null;
  warningMinutes?: number[];
  enabled?: boolean;
}

export const tasks = {
  list: () => request<TasksResponse>('/tasks'),
  runs: () => request<TaskRunsResponse>('/tasks/runs'),
  create: (payload: TaskPayload) =>
    request<unknown>('/tasks', { method: 'POST', body: JSON.stringify(payload) }),
  update: (id: number, payload: Partial<TaskPayload>) =>
    request<unknown>(`/tasks/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  remove: (id: number) => request<unknown>(`/tasks/${id}`, { method: 'DELETE' }),
};

/* ------------------------------------------------------------------ */
/* Network, permissions, audit, settings                               */
/* ------------------------------------------------------------------ */

export const network = {
  info: () => request<NetworkInfo>('/network'),
};

export const permissions = {
  users: () => request<UsersResponse | PanelUser[]>('/permissions/users'),
  create: (username: string, password: string, role: Role, sections?: string[]) =>
    request<unknown>('/permissions/users', {
      method: 'POST',
      body: JSON.stringify({ username, password, role, sections }),
    }),
  update: (
    id: number | string,
    payload: {
      role?: Role;
      password?: string;
      username?: string;
      disabled?: boolean;
      minecraftName?: string | null;
      autoOp?: boolean;
      /** The management sections the account may reach. */
      sections?: string[];
    },
  ) =>
    request<unknown>(`/permissions/users/${encodeURIComponent(String(id))}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  /** Enables or disables an account without deleting it. */
  setState: (id: number | string, state: 'enable' | 'disable') =>
    request<unknown>(`/permissions/users/${encodeURIComponent(String(id))}/${state}`, {
      method: 'POST',
    }),
  remove: (id: number | string) =>
    request<unknown>(`/permissions/users/${encodeURIComponent(String(id))}`, { method: 'DELETE' }),
};

/* ------------------------------------------------------------------ */
/* Minecraft management                                                */
/* ------------------------------------------------------------------ */
export const minecraft = {
  management: () => request<MinecraftManagementResponse>('/minecraft/management'),
  setMotd: (motd: string) =>
    request<{ ok: boolean; motd: string; restartRequired: boolean }>('/minecraft/motd', {
      method: 'PUT',
      body: JSON.stringify({ motd }),
    }),
  inventory: (name: string) =>
    request<InventoryResponse>(`/minecraft/inventory/${encodeURIComponent(name)}`),
  wipeInventory: (name: string, confirm: boolean) =>
    request<{ ok: boolean; message: string }>(
      `/minecraft/inventory/${encodeURIComponent(name)}/wipe`,
      { method: 'POST', body: JSON.stringify({ confirm }) },
    ),
  addOp: (name: string, level = 4) =>
    request<{ ok: boolean; ops: MinecraftManagementResponse['ops'] }>(
      `/minecraft/ops/${encodeURIComponent(name)}`,
      { method: 'POST', body: JSON.stringify({ level }) },
    ),
  removeOp: (name: string) =>
    request<{ ok: boolean; ops: MinecraftManagementResponse['ops'] }>(
      `/minecraft/ops/${encodeURIComponent(name)}`,
      { method: 'DELETE' },
    ),
  ipBan: (ip: string, reason: string) =>
    request<{ ok: boolean; message: string }>('/minecraft/ipban', {
      method: 'POST',
      body: JSON.stringify({ ip, reason }),
    }),
  mute: (name: string, reason: string) =>
    request<{ ok: boolean; message: string }>(`/minecraft/mute/${encodeURIComponent(name)}`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  setAutoOp: (enabled: boolean, playerName?: string | null) =>
    request<{ ok: boolean; enabled: boolean; playerName: string | null; uuid: string | null }>(
      '/minecraft/auto-op',
      { method: 'PUT', body: JSON.stringify({ enabled, playerName }) },
    ),
  uploadIcon: (file: File) => {
    const form = new FormData();
    form.append('file', file);
    return request<{ ok: boolean; restartRequired: boolean }>('/minecraft/icon', {
      method: 'PUT',
      body: form,
    });
  },
  removeIcon: () => request<{ ok: boolean }>('/minecraft/icon', { method: 'DELETE' }),
};

export const brand = {
  info: () => request<BrandResponse>('/brand'),
  uploadLogo: (file: File) => {
    const form = new FormData();
    form.append('file', file);
    return request<{ ok: boolean; logo: string | null }>('/brand/logo', { method: 'PUT', body: form });
  },
  removeLogo: () => request<{ ok: boolean; logo: null }>('/brand/logo', { method: 'DELETE' }),
};

export const audit = {
  list: (params: { page?: number; pageSize?: number; actor?: string; action?: string }) =>
    request<Paginated<AuditEntry>>(`/audit${query({ ...params })}`),
};

export const settings = {
  get: () => request<PanelSettings>('/settings'),
  update: (payload: PanelSettings) =>
    request<PanelSettings>('/settings', { method: 'PUT', body: JSON.stringify(payload) }),
};

export const health = {
  check: () => request<HealthResponse>('/health'),
};

export type { AuditResponse, ConsoleHistoryResponse };
