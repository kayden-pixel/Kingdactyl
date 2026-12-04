import type { PluginProject, PluginVersion } from '../contract.js';
import { toNumber, toObjectArray, toStringArray, toText, toTextOrNull } from './normalize.js';

/**
 * CurseForge API client.
 *
 * CurseForge requires an API key. When no key is configured the client
 * reports itself as unavailable and the panel hides CurseForge results
 * rather than pretending the source works.
 *
 * Reference: https://docs.curseforge.com/rest-api/
 */
const API_BASE = 'https://api.curseforge.com/v1';

/** CurseForge class ids for the Bukkit-family server software. */
export const CURSEFORGE_BUKKIT_CLASSES = {
  Bukkit: 5,
  Spigot: 6,
  Paper: 7,
  Purpur: 8,
  Folia: 9,
} as const;

/** How long a project's file list is reused before it is fetched again. */
const FILE_CACHE_TTL_MS = 5 * 60_000;

export interface CurseForgeSearchOptions {
  query?: string;
  gameVersion?: string;
  /** CurseForge class id, e.g. 7 for Paper. */
  classId?: number;
  limit?: number;
  offset?: number;
  sortField?: number;
  index?: number;
}

interface CurseForgeFile {
  id: number;
  displayName?: string;
  fileName?: string;
  releaseType?: number;
  fileStatus?: number;
  hashes?: number[];
  fileDate?: string;
  fileLength?: number;
  downloadCount?: number;
  downloadUrl?: string | null;
  /** Optional in the CurseForge schema. */
  gameVersions?: string[];
  sortableGameVersions?: { gameVersionName: string; gameVersion: string }[];
}

export class CurseForgeClient {
  /**
   * Cached file lists and the class id of every project seen in a search.
   *
   * CurseForge file objects do not carry the loader, so the class id of the
   * parent project is remembered here and applied to its files.
   */
  private readonly fileCache = new Map<number, { at: number; files: PluginVersion[] }>();
  private readonly classByProject = new Map<number, number>();

  constructor(
    private readonly apiKey: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  get available(): boolean {
    return this.apiKey.trim().length > 0;
  }

  private async request<T>(path: string): Promise<T> {
    const response = await this.fetchImpl(`${API_BASE}${path}`, {
      headers: {
        'x-api-key': this.apiKey,
        Accept: 'application/json',
      },
    });

    if (response.status === 403) {
      throw new Error('The CurseForge API key was rejected.');
    }
    if (!response.ok) {
      throw new Error(`CurseForge request failed with status ${response.status}.`);
    }
    return (await response.json()) as T;
  }

  /**
   * Searches for Bukkit-family plugins.
   *
   * The class filter keeps Forge and Fabric projects out of the results.
   */
  async search(options: CurseForgeSearchOptions): Promise<{ projects: PluginProject[]; total: number }> {
    const limit = Math.min(options.limit ?? 30, 50);
    const offset = options.offset ?? 0;

    const params = new URLSearchParams({
      gameId: '432',
      classId: String(options.classId ?? CURSEFORGE_BUKKIT_CLASSES.Paper),
      limit: String(limit),
      offset: String(offset),
      sortField: String(options.sortField ?? 6),
      index: String(options.index ?? 0),
    });
    if (options.query) params.set('searchFilter', options.query);
    if (options.gameVersion) params.set('gameVersion', options.gameVersion);

    const result = await this.request<{ data: CurseForgeProject[]; pagination: { totalCount: number } }>(
      `/mods/search?${params.toString()}`,
    );

    return {
      projects: result.data.map((project) => {
        const classId = toNumber(project.classId, CURSEFORGE_BUKKIT_CLASSES.Paper);
        this.classByProject.set(toNumber(project.id), classId);
        return mapProject(project);
      }),
      total: result.pagination.totalCount,
    };
  }

  async files(projectId: number): Promise<PluginVersion[]> {
    const cached = this.fileCache.get(projectId);
    if (cached && Date.now() - cached.at < FILE_CACHE_TTL_MS) {
      return cached.files;
    }
    const result = await this.request<{ data: CurseForgeFile[] }>(`/mods/${projectId}/files`);
    const loader = classIdToLoader(this.classByProject.get(projectId) ?? CURSEFORGE_BUKKIT_CLASSES.Paper);
    const files = result.data.map((file) => mapFile(file, loader));
    this.fileCache.set(projectId, { at: Date.now(), files });
    return files;
  }

  /**
   * Downloads a project file and verifies the checksums CurseForge
   * published for it.
   */
  async download(fileId: number): Promise<{ buffer: Buffer; fileName: string }> {
    const result = await this.request<{ data: CurseForgeFile }>(`/mods/files/${fileId}`);
    const file = result.data;
    if (!file?.downloadUrl) {
      throw new Error('This file is not available for download.');
    }

    const response = await this.fetchImpl(file.downloadUrl);
    if (!response.ok) {
      throw new Error(`Download failed with status ${response.status}.`);
    }
    const buffer = Buffer.from(await response.arrayBuffer());

    // CurseForge hashes are stored as a flat array of byte values.
    const sha1 = hashAt(file.hashes ?? [], 0);
    const md5 = hashAt(file.hashes ?? [], 1);
    const { verifyChecksums } = await import('./modrinth.js');
    verifyChecksums(buffer, { sha1, md5 });

    return { buffer, fileName: toText(file.fileName, `file-${fileId}.jar`) };
  }
}

interface CurseForgeProject {
  id: number;
  name?: string;
  slug?: string;
  summary?: string;
  logo?: { url?: string } | null;
  links?: { websiteUrl?: string; sourceUrl?: string } | null;
  authors?: { name?: string }[];
  categories?: { id?: number; slug?: string; name?: string }[];
  /** Optional in the CurseForge schema. */
  gameVersions?: string[];
  downloadCount?: number;
  dateModified?: string;
  classId?: number;
}

function mapProject(project: CurseForgeProject): PluginProject {
  const authors = toObjectArray(project.authors)
    .map((author) => toText(author.name))
    .filter((name) => name.length > 0);

  const categories = toObjectArray(project.categories)
    .map((category) => toText(category.name))
    .filter((name) => name.length > 0);

  return {
    id: toText(project.id),
    source: 'curseforge',
    slug: toText(project.slug, toText(project.id)),
    title: toText(project.name, 'Unknown project'),
    description: toText(project.summary),
    iconUrl: toTextOrNull(project.logo?.url),
    author: authors.join(', ') || 'Unknown',
    categories,
    // CurseForge omits `gameVersions` for some projects; normalise here so
    // the panel never sees an undefined array.
    gameVersions: toStringArray(project.gameVersions),
    loaders: [classIdToLoader(toNumber(project.classId))],
    downloads: toNumber(project.downloadCount),
    installed: false,
    installedVersion: null,
    latestCompatibleVersion: null,
    updateAvailable: false,
    dependencies: [],
    dateModified: toTextOrNull(project.dateModified),
  };
}

function mapFile(file: CurseForgeFile, loader: string): PluginVersion {
  const sha1 = hashAt(file.hashes ?? [], 0);
  const md5 = hashAt(file.hashes ?? [], 1);
  const displayName = toText(file.displayName, `File ${toText(file.id)}`);
  return {
    id: toText(file.id),
    projectId: '',
    versionNumber: displayName,
    name: displayName,
    downloadUrl: toTextOrNull(file.downloadUrl),
    fileName: toText(file.fileName, `${displayName}.jar`),
    size: toNumber(file.fileLength),
    sha512: null,
    sha1,
    md5,
    gameVersions: toStringArray(file.gameVersions),
    loaders: [loader],
    publishedAt: toText(file.fileDate),
    dependencies: [],
  };
}

function classIdToLoader(classId: number): string {
  const entry = Object.entries(CURSEFORGE_BUKKIT_CLASSES).find(([, id]) => id === classId);
  return entry ? entry[0].toLowerCase() : 'paper';
}

/** Converts CurseForge's flat byte array into a hex string. */
function bytesToHex(bytes: number[] | undefined): string | null {
  if (!bytes || bytes.length === 0) return null;
  return Buffer.from(bytes).toString('hex');
}

/**
 * Reads one checksum out of CurseForge's flat hash array.
 *
 * CurseForge publishes the two digests as one flat byte array: the first
 * 20 bytes are the SHA-1 and the following 16 bytes are the MD5.
 */
function hashAt(hashes: number[], index: number): string | null {
  const sha1 = hashes.slice(0, 20);
  const md5 = hashes.slice(20, 36);

  const slice = index === 0 ? sha1 : md5;
  if (slice.length === 0) return null;
  return Buffer.from(slice).toString('hex');
}