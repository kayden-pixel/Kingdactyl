import fs from 'node:fs/promises';
import path from 'node:path';
import { FileManager } from '../files/manager.js';
import YAML from 'yaml';
import type { Config } from '../config.js';
import type { Db } from '../db.js';
import type { ConfigField, ConfigFileDescriptor, ConfigSchema } from '../contract.js';

/**
 * Graphical configuration editors.
 *
 * Each descriptor names a file, how to parse it, and the fields it
 * exposes. Values are validated before anything is written, and a backup
 * of the previous file is always created first.
 */
export class ConfigEditor {
  constructor(
    private readonly config: Config,
    private readonly db: Db,
  ) {}

  get descriptors(): ConfigFileDescriptor[] {
    return [
      {
        id: 'server-properties',
        path: 'server.properties',
        label: 'Server Properties',
        format: 'properties',
        restartRequired: true,
        description: 'Core server settings: port, MOTD, difficulty, player limits.',
      },
      {
        id: 'paper-global',
        path: 'config/paper-global.yml',
        label: 'Paper Global Configuration',
        format: 'yaml',
        restartRequired: true,
        description: 'Paper server wide performance and behaviour settings.',
      },
      {
        id: 'paper-world-default',
        path: 'config/paper-world-defaults.yml',
        label: 'Paper World Defaults',
        format: 'yaml',
        restartRequired: true,
        description: 'Per-world Paper settings such as chunk generation and mob limits.',
      },
      {
        id: 'spigot',
        path: 'spigot.yml',
        label: 'Spigot Configuration',
        format: 'yaml',
        restartRequired: true,
        description: 'Spigot view distance, entity activation and hopper settings.',
      },
      {
        id: 'bukkit',
        path: 'bukkit.yml',
        label: 'Bukkit Configuration',
        format: 'yaml',
        restartRequired: true,
        description: 'Bukkit level settings and spawn configuration.',
      },
      {
        id: 'eula',
        path: 'eula.txt',
        label: 'Minecraft EULA',
        format: 'properties',
        restartRequired: false,
        description: 'The Minecraft End User License Agreement acceptance.',
      },
    ];
  }

  /** Builds a descriptor for a plugin's YAML configuration file. */
  pluginDescriptor(pluginName: string, relativePath: string): ConfigFileDescriptor {
    return {
      id: `plugin-${pluginName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      path: relativePath,
      label: `${pluginName} Configuration`,
      format: 'yaml',
      restartRequired: false,
      description: `Configuration for the ${pluginName} plugin.`,
    };
  }

  /**
   * Reads a configuration file and returns the editable fields.
   *
   * Fields the schema does not know about are still exposed as raw text
   * fields so nothing is hidden from the operator.
   */
  async read(descriptor: ConfigFileDescriptor): Promise<ConfigSchema> {
    const absolute = this.resolvePath(descriptor.path);

    let raw = '';
    try {
      raw = await fs.readFile(absolute, 'utf8');
    } catch {
      return { descriptor, fields: [] };
    }

    if (descriptor.format === 'properties') {
      return { descriptor, fields: this.propertiesToFields(raw, descriptor.path) };
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = YAML.parse(raw) as Record<string, unknown>;
    } catch (error) {
      throw new ConfigValidationError(
        `This file is not valid YAML: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (!parsed || typeof parsed !== 'object') {
      throw new ConfigValidationError('This YAML file does not contain a mapping at its root.');
    }

    return { descriptor, fields: yamlToFields(parsed) };
  }

  /**
   * Validates and writes a configuration file.
   *
   * The values are applied to the parsed document, then the whole file is
   * re-serialised and validated again before it replaces the original.
   *
   * YAML files are edited through a document rather than a plain object, so
   * comments, key order and the exact formatting of untouched values survive
   * the save. A plain parse and re-serialise would silently drop every
   * comment and rewrite unrelated values such as `2048.0` into `2048`.
   */
  async save(
    descriptor: ConfigFileDescriptor,
    values: Record<string, string>,
    actor: string,
  ): Promise<{ restartRequired: boolean; backupPath: string; warnings: string[]; changed: boolean }> {
    const absolute = this.resolvePath(descriptor.path);
    const warnings: string[] = [];
    const schema = await this.read(descriptor);
    for (const [key, value] of Object.entries(values)) {
      if (typeof value !== 'string') throw new ConfigValidationError('Configuration values must be strings.');
      const field = schema.fields.find(field => field.key === key);
      if (field?.type === 'number' && (!value.trim() || !Number.isFinite(Number(value)))) throw new ConfigValidationError(`${key} must be a number.`);
      if (field?.type === 'boolean' && !['true', 'false'].includes(value)) throw new ConfigValidationError(`${key} must be true or false.`);
      if (descriptor.format === 'properties' && /[\r\n]/.test(value)) throw new ConfigValidationError('Property values cannot contain line breaks.');
    }
    let changed = false;

    const original = await fs.readFile(absolute, 'utf8').catch(() => '');

    let updated: string;
    if (descriptor.format === 'properties') {
      updated = applyProperties(original, values);
      changed = updated !== original;
    } else {
      // The document keeps comments, key order and the original formatting
      // of every value that was not edited.
      let document: YAML.Document.Parsed;
      try {
        document = YAML.parseDocument(original);
      } catch (error) {
        throw new ConfigValidationError(
          `This file is not valid YAML and cannot be edited safely: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      if (document.errors.length > 0) {
        throw new ConfigValidationError(
          `This file is not valid YAML and cannot be edited safely: ${document.errors[0]?.message ?? 'unknown error'}`,
        );
      }
      if (document.contents === null || typeof document.contents !== 'object') {
        throw new ConfigValidationError('This YAML file does not contain a mapping at its root.');
      }

      for (const [key, rawValue] of Object.entries(values)) {
        const parts = key.split('.');
        const current = toPlainValue(document.getIn(parts));
        const coerced = coerceValue(rawValue, current);
        if (coerced === undefined) {
          warnings.push(`${key} was left unchanged because the value could not be interpreted.`);
          continue;
        }
        // A value that is already exactly right is left alone, so the
        // original formatting of that entry survives the save.
        if (current !== undefined && sameValue(current, coerced)) continue;
        document.setIn(parts, coerced);
        changed = true;
      }

      if (!changed) {
        // Nothing was different, so the file is not rewritten at all. This
        // keeps its formatting byte for byte.
        return {
          restartRequired: false,
          backupPath: '',
          warnings,
          changed: false,
        };
      }

      try {
        updated = document.toString({ lineWidth: 0 });
      } catch (error) {
        throw new ConfigValidationError(
          `The edited configuration could not be serialised: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    // Re-parse the result to confirm it is still valid.
    if (descriptor.format === 'yaml') {
      try {
        YAML.parse(updated);
      } catch (error) {
        throw new ConfigValidationError(
          `The edited configuration failed validation and was not saved: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    // Nothing changed, so the file is left exactly as it is and no backup
    // is written.
    if (!changed) {
      return {
        restartRequired: false,
        backupPath: '',
        warnings,
        changed: false,
      };
    }

    const backupPath = await this.createBackup(absolute);
    const temporary = absolute + '.saving';
    try { await fs.writeFile(temporary, updated, { encoding: 'utf8', flag: 'wx' }); await fs.rename(temporary, absolute); }
    finally { await fs.unlink(temporary).catch(() => undefined); }

    this.db
      .prepare(
        'INSERT INTO config_backups (path, backup_path, created_at, actor) VALUES (?, ?, ?, ?)',
      )
      .run(descriptor.path, backupPath, new Date().toISOString(), actor);

    return {
      restartRequired: descriptor.restartRequired,
      backupPath,
      warnings,
      changed: true,
    };
  }

  /** Lists the most recent configuration backups. */
  async backups(limit = 50): Promise<{ path: string; backupPath: string; createdAt: string; actor: string }[]> {
    const rows = this.db
      .prepare(
        'SELECT path, backup_path, created_at, actor FROM config_backups ORDER BY id DESC LIMIT ?',
      )
      .all(limit) as unknown as {
      path: string;
      backup_path: string;
      created_at: string;
      actor: string;
    }[];

    return rows.map((row) => ({
      path: row.path,
      backupPath: row.backup_path,
      createdAt: row.created_at,
      actor: row.actor,
    }));
  }

  private resolvePath(relative: string): string {
    const cleaned = relative.replace(/\\/g, '/').replace(/^\/+/, '');
    if (cleaned.includes('..')) {
      throw new ConfigValidationError('Invalid configuration path.');
    }
    return new FileManager(this.config).resolve(cleaned);
  }

  private async createBackup(absolute: string): Promise<string> {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const name = `${path.basename(absolute)}.${stamp}.bak`;
    const backupPath = path.join(this.config.dataDir, 'config-backups', name);
    await fs.mkdir(path.dirname(backupPath), { recursive: true });
    try { await fs.copyFile(absolute, backupPath); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') await fs.writeFile(backupPath,'',{flag:'wx'});
      else throw error;
    }
    return backupPath;
  }

  /** Builds the editable field list for a `.properties` file. */
  private propertiesToFields(raw: string, filePath: string): ConfigField[] {
    const fields: ConfigField[] = [];

    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('!')) continue;
      const separator = trimmed.indexOf('=');
      if (separator === -1) continue;

      const key = trimmed.slice(0, separator).trim();
      const value = trimmed.slice(separator + 1).trim();

      fields.push({
        key,
        label: describeKey(key),
        type: inferType(key, value),
        value,
        description: describeProperty(key),
        ...(key === 'motd' || key === 'resource-pack' ? { advanced: true } : {}),
      });
    }

    // server.properties always needs these keys present, even on a fresh
    // file that has not been customised yet.
    const known = new Set(fields.map((field) => field.key));
    for (const required of ['server-port', 'max-players', 'difficulty', 'view-distance', 'simulation-distance']) {
      if (!known.has(required)) {
        fields.push({
          key: required,
          label: describeKey(required),
          type: inferType(required, ''),
          value: '',
          description: describeProperty(required),
        });
      }
    }

    return fields.sort((a, b) => a.key.localeCompare(b.key));
  }
}

export class ConfigValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigValidationError';
  }
}

/** Turns a YAML document into a flat list of editable dotted-path fields. */
export function yamlToFields(value: Record<string, unknown>, prefix = ''): ConfigField[] {
  const fields: ConfigField[] = [];

  for (const [key, raw] of Object.entries(value)) {
    const fullKey = prefix ? `${prefix}.${key}` : key;

    if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
      fields.push(...yamlToFields(raw as Record<string, unknown>, fullKey));
      continue;
    }

    if (Array.isArray(raw)) {
      fields.push({
        key: fullKey,
        label: describeKey(fullKey),
        type: 'text',
        value: raw.join(', '),
        description: 'Comma separated list.',
      });
      continue;
    }

    fields.push({
      key: fullKey,
      label: describeKey(fullKey),
      type: inferYamlType(raw),
      value: typeof raw === 'boolean' ? String(raw) : typeof raw === 'number' ? String(raw) : String(raw ?? ''),
      description: describeProperty(fullKey),
      ...(isAdvancedKey(fullKey) ? { advanced: true } : {}),
    });
  }

  return fields;
}

/**
 * Converts a string input into the type of the current value.
 * Returns undefined when the input cannot be represented.
 *
 * The type of the value that is already in the file decides how the input is
 * read. A list stays a list, a number stays a number and a quoted string
 * stays a string, so a save never changes the shape of a setting the
 * operator did not touch.
 */
export function coerceValue(
  input: string,
  current: unknown,
): string | number | boolean | string[] | undefined {
  if (Array.isArray(current)) {
    // The editor shows a list as one comma separated line. An unchanged line
    // gives the same list back, so the file is not rewritten at all.
    const parts =
      input.trim() === ''
        ? []
        : input
            .split(',')
            .map((part) => part.trim())
            .filter((part) => part !== '');
    if (sameValue(current, parts)) return current as string[];
    return parts;
  }
  if (typeof current === 'boolean') {
    if (input === 'true') return true;
    if (input === 'false') return false;
    return undefined;
  }
  if (typeof current === 'number') {
    const parsed = Number(input);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  if (typeof current === 'string') {
    // The value is a string in the file, so it stays one.
    return input;
  }
  if (input === 'true') return true;
  if (input === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(input)) return Number(input);
  return input;
}

/**
 * Compares two configuration values.
 *
 * Lists are compared element by element, so a list that was only flattened
 * for the editor is recognised as unchanged.
 */
export function sameValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((entry, index) => String(entry) === String(b[index]));
  }
  return a === b;
}

/**
 * Turns a value read from a document into a plain value.
 *
 * A document hands back its own node objects for lists and maps, so a list
 * has to be converted before it can be compared with what the editor
 * received.
 */
function toPlainValue(value: unknown): unknown {
  if (value && typeof value === 'object') {
    const node = value as { toJSON?: () => unknown };
    if (typeof node.toJSON === 'function') return node.toJSON();
  }
  return value;
}

/**
 * Applies changed values to a `.properties` document, preserving comments.
 *
 * A line that already holds the wanted value is left exactly as it is, and a
 * trailing comment on a changed line is kept. Only the lines that really
 * changed are rewritten, so a save does not reshuffle the whole file.
 */
export function applyProperties(original: string, values: Record<string, string>): string {
  const lines = original.split(/\r?\n/);
  const seen = new Set<string>();

  const updated = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('!')) return line;

    const separator = trimmed.indexOf('=');
    if (separator === -1) return line;

    const key = trimmed.slice(0, separator).trim();
    if (!(key in values)) return line;

    const current = trimmed.slice(separator + 1).trim();
    const wanted = values[key];
    // An unchanged value keeps the original line, including its spacing.
    if (current === wanted) {
      seen.add(key);
      return line;
    }

    seen.add(key);
    // The text after the value is a trailing comment and is kept.
    const valueStart = line.indexOf('=') + 1;
    const rest = line.slice(valueStart);
    const commentAt = rest.search(/\s[#!]/);
    const trailing = commentAt >= 0 ? rest.slice(commentAt).trimEnd() : '';
    const prefix = line.slice(0, line.indexOf('='));

    return trailing ? `${prefix}=${wanted} ${trailing}` : `${prefix}=${wanted}`;
  });

  const missing = Object.keys(values).filter((key) => !seen.has(key));
  if (missing.length > 0) {
    updated.push('', '# Added by KingDactyl', ...missing.map((key) => `${key}=${values[key]}`));
  }

  return updated.join('\n');
}

function inferType(key: string, value: string): ConfigField['type'] {
  if (value === 'true' || value === 'false') return 'boolean';
  if (/^-?\d+$/.test(value)) return 'number';
  if (key === 'motd') return 'text';
  return 'string';
}

function inferYamlType(value: unknown): ConfigField['type'] {
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'number') return 'number';
  return 'string';
}

function isAdvancedKey(key: string): boolean {
  const lower = key.toLowerCase();
  return (
    lower.includes('hopper') ||
    lower.includes('entity-activation') ||
    lower.includes('merge') ||
    lower.includes('spike') ||
    lower.includes('unsupported')
  );
}

/** Produces a readable label from a configuration key. */
export function describeKey(key: string): string {
  const last = key.split('.').pop() ?? key;
  return last
    .replace(/[-_]/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/^./, (character) => character.toUpperCase());
}

const PROPERTY_DESCRIPTIONS: Record<string, string> = {
  'server-port': 'TCP port the server listens on. Must match an allocated network port.',
  'max-players': 'Maximum number of players allowed to connect at once.',
  difficulty: 'peaceful, easy, normal, hard, or hardest.',
  'view-distance': 'Chunk radius sent to players. Lower values reduce bandwidth and CPU use.',
  'simulation-distance': 'Chunk radius the server simulates. Lower values reduce server load.',
  motd: 'Message shown in the server list.',
  'server-ip': 'Leave empty to listen on every interface.',
  'online-mode': 'When true, players authenticate with Mojang. Turn off only with an offline-mode proxy.',
  'allow-flight': 'Lets players fly in survival.',
  'enable-command-block': 'Enables the /setblock and similar operator commands.',
  'white-list': 'Only whitelisted players may join.',
  'spawn-protection': 'Radius in blocks around spawn that operators cannot edit.',
  'max-players-per-world': 'Maximum players allowed in a single world.',
  'level-name': 'Name of the main world folder.',
  'level-seed': 'Seed used when a world is first generated.',
  'pvp': 'Whether players can damage each other.',
  'network-compression-threshold': 'Size in bytes before packet compression is used.',
  'player-idle-timeout': 'Minutes of inactivity before a player is kicked.',
  'prevent-proxy-connections': 'Rejects connections made through a proxy.',
};

function describeProperty(key: string): string | undefined {
  return PROPERTY_DESCRIPTIONS[key];
}
