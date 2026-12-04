import type { PluginProject, PluginSource, PluginVersion } from '../contract.js';
import {
  toNumber,
  toObjectArray,
  toStringArray,
  toText,
  toTextOrNull,
} from './normalize.js';

/**
 * Modrinth API client.
 *
 * Only plugins (Bukkit/Spigot/Paper) are exposed. Mods for Forge or
 * Fabric are never returned, so a Paper server can never be offered a
 * mod loader artifact.
 */
const API_BASE = 'https://api.modrinth.com/v2';

/** Loaders that correspond to a Bukkit-family server. */
export const BUKKIT_LOADERS = ['bukkit', 'spigot', 'paper', 'purpur', 'folia'] as const;

/** How long a project's version list is reused before it is fetched again. */
const VERSION_CACHE_TTL_MS = 5 * 60_000;

export interface ModrinthSearchOptions {
  query?: string;
  /** Minecraft version to filter by, e.g. "1.21.4". */
  gameVersion?: string;
  /** Loader to filter by, e.g. "paper". */
  loader?: string;
  category?: string;
  limit?: number;
  offset?: number;
  index?: 'relevance' | 'downloads' | 'follows' | 'newest' | 'updated';
}

interface ModrinthHit {
  project_id: string;
  slug?: string;
  title?: string;
  description?: string;
  icon_url?: string | null;
  author?: string;
  categories?: string[];
  versions?: string[];
  /** Optional in the Modrinth schema; absent for some hits. */
  game_versions?: string[];
  loaders?: string[];
  downloads?: number;
  follows?: number;
  date_modified?: string;
  project_type?: string;
}

interface ModrinthVersion {
  id: string;
  project_id: string;
  name?: string;
  version_number?: string;
  date_published?: string;
  game_versions?: string[];
  loaders?: string[];
  downloads?: number;
  dependencies?: {
    version_id?: string | null;
    project_id?: string | null;
    dependency_type?: 'required' | 'optional' | 'embedded';
  }[];
  files?: {
    filename?: string;
    primary?: boolean;
    size?: number;
    hashes?: { sha512?: string; sha1?: string; md5?: string };
    url?: string;
  }[];
}

export class ModrinthClient {
  /**
   * Cached version lists.
   *
   * A search returns project metadata only, so the panel has to ask for the
   * versions of every project it wants to describe. The cache keeps that from
   * hammering the API while the operator pages through results.
   */
  private readonly versionCache = new Map<string, { at: number; versions: PluginVersion[] }>();

  constructor(
    private readonly userAgent: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async request<T>(path: string): Promise<T> {
    const response = await this.fetchImpl(`${API_BASE}${path}`, {
      headers: {
        'User-Agent': this.userAgent,
        Accept: 'application/json',
      },
    });

    if (!response.ok) {
      throw new Error(`Modrinth request failed with status ${response.status}.`);
    }
    return (await response.json()) as T;
  }

  /**
   * Searches for Bukkit-family plugins.
   *
   * The facet list always pins `project_type:plugin` and restricts the
   * loader to Bukkit-family loaders, which is what keeps Forge and Fabric
   * mods out of the results.
   */
  async search(options: ModrinthSearchOptions): Promise<{ projects: PluginProject[]; total: number }> {
    const limit = Math.min(options.limit ?? 30, 100);
    const offset = options.offset ?? 0;

    const facets: string[][] = [
      ['project_type:plugin'],
      // Accept any Bukkit-family loader.
      BUKKIT_LOADERS.map((loader) => `categories:${loader}`),
    ];

    if (options.gameVersion) {
      facets.push([`versions:${options.gameVersion}`]);
    }
    if (options.loader) {
      facets.push([`categories:${options.loader}`]);
    }
    if (options.category) {
      facets.push([`categories:${options.category}`]);
    }

    const params = new URLSearchParams({
      facets: JSON.stringify(facets),
      limit: String(limit),
      offset: String(offset),
      index: options.index ?? 'relevance',
    });
    if (options.query) params.set('query', options.query);

    const result = await this.request<{ hits: ModrinthHit[]; total_hits: number }>(
      `/search?${params.toString()}`,
    );

    return {
      projects: result.hits.map((hit) => mapHitToProject(hit)),
      total: result.total_hits,
    };
  }

  /** Lists every version of a project, newest first. */
  async versions(projectId: string): Promise<PluginVersion[]> {
    const cached = this.versionCache.get(projectId);
    if (cached && Date.now() - cached.at < VERSION_CACHE_TTL_MS) {
      return cached.versions;
    }
    const raw = await this.request<ModrinthVersion[]>(`/project/${encodeURIComponent(projectId)}/version`);
    const versions = raw.map(mapVersion);
    this.versionCache.set(projectId, { at: Date.now(), versions });
    return versions;
  }

  /** Fetches one version by its id. */
  async version(versionId: string): Promise<PluginVersion> {
    const raw = await this.request<ModrinthVersion>(`/version/${encodeURIComponent(versionId)}`);
    return mapVersion(raw);
  }

  /** Downloads a version's primary file and verifies its checksums. */
  async download(version: PluginVersion): Promise<{ buffer: Buffer; fileName: string }> {
    const raw = await this.request<ModrinthVersion>(`/version/${encodeURIComponent(version.id)}`);
    const files = Array.isArray(raw.files) ? raw.files : [];
    const primary = files.find((file) => file.primary) ?? files[0];
    if (!primary?.url) throw new Error('This version has no downloadable file.');

    const response = await this.fetchImpl(primary.url, { headers: { 'User-Agent': this.userAgent } });
    if (!response.ok) {
      throw new Error(`Download failed with status ${response.status}.`);
    }
    const buffer = Buffer.from(await response.arrayBuffer());

    const hashes = primary.hashes ?? {};
    verifyChecksums(buffer, {
      sha512: hashes.sha512 ?? null,
      sha1: hashes.sha1 ?? null,
      md5: hashes.md5 ?? null,
    });

    return { buffer, fileName: toText(primary.filename, `${version.fileName}`) };
  }
}

function mapHitToProject(hit: ModrinthHit): PluginProject {
  return {
    id: toText(hit.project_id),
    source: 'modrinth',
    slug: toText(hit.slug, toText(hit.project_id)),
    title: toText(hit.title, 'Unknown project'),
    description: toText(hit.description),
    iconUrl: toTextOrNull(hit.icon_url),
    author: toText(hit.author, 'Unknown'),
    categories: toStringArray(hit.categories),
    // Modrinth omits `game_versions` for some hits; the panel must never
    // receive an undefined array here.
    gameVersions: toStringArray(hit.game_versions),
    loaders: toStringArray(hit.loaders),
    downloads: toNumber(hit.downloads),
    installed: false,
    installedVersion: null,
    latestCompatibleVersion: null,
    updateAvailable: false,
    dependencies: [],
    dateModified: toTextOrNull(hit.date_modified),
  };
}

function mapVersion(raw: ModrinthVersion): PluginVersion {
  const files = Array.isArray(raw.files) ? raw.files : [];
  const primary = files.find((file) => file.primary) ?? files[0];
  const hashes = primary?.hashes ?? {};

  return {
    id: toText(raw.id),
    projectId: toText(raw.project_id),
    versionNumber: toText(raw.version_number, '0.0.0'),
    name: toText(raw.name, toText(raw.version_number, 'Unknown')),
    downloadUrl: toTextOrNull(primary?.url),
    fileName: toText(primary?.filename, `${toText(raw.name, 'plugin')}.jar`),
    size: toNumber(primary?.size),
    sha512: toTextOrNull(hashes.sha512),
    sha1: toTextOrNull(hashes.sha1),
    md5: toTextOrNull(hashes.md5),
    gameVersions: toStringArray(raw.game_versions),
    loaders: toStringArray(raw.loaders),
    publishedAt: toText(raw.date_published),
    dependencies: toObjectArray(raw.dependencies).map((dependency) => ({
      projectId: toText(dependency.project_id),
      versionId: toTextOrNull(dependency.version_id),
      type: normaliseDependencyType(dependency.dependency_type),
    })),
  };
}

/** CurseForge and Modrinth use the same three dependency kinds. */
function normaliseDependencyType(
  value: unknown,
): 'required' | 'optional' | 'embedded' {
  return value === 'optional' || value === 'embedded' ? value : 'required';
}

/**
 * Verifies a downloaded artifact against the checksums the API advertised.
 * A mismatch means the artifact is rejected rather than installed.
 */
export function verifyChecksums(
  buffer: Buffer,
  expected: { sha512?: string | null; sha1?: string | null; md5?: string | null },
): void {
  const checks: { algorithm: string; expected: string | null | undefined }[] = [
    { algorithm: 'sha512', expected: expected.sha512 },
    { algorithm: 'sha1', expected: expected.sha1 },
    { algorithm: 'md5', expected: expected.md5 },
  ];

  for (const check of checks) {
    if (!check.expected) continue;
    const actual = hashBuffer(buffer, check.algorithm);
    if (actual.toLowerCase() !== check.expected.toLowerCase()) {
      throw new Error(
        `Checksum verification failed for ${check.algorithm}: expected ${check.expected}, got ${actual}.`,
      );
    }
  }
}

import { createHash } from 'node:crypto';

function hashBuffer(buffer: Buffer, algorithm: string): string {
  return createHash(algorithm).update(buffer).digest('hex');
}
