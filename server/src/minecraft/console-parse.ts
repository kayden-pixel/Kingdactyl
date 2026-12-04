/**
 * Parsers for the Minecraft server's own console output.
 *
 * Everything the panel shows about the running server is derived from what
 * the server actually printed, so these helpers only look for the lines
 * Paper really writes.
 */

/** Removes the terminal colour codes Minecraft prints. */
export function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-9;]*m/g, '');
}

/**
 * Parses the answer of the `list` console command.
 *
 * Paper answers with: "There are 2 of a max of 20 players online: Steve, Alex".
 * The line may be prefixed with the server's log timestamp and a
 * "System chat:" marker, and it may be wrapped in colour codes.
 */
export function parsePlayerList(response: string): string[] {
  const plain = stripAnsi(response);
  const match = /There are (\d+) of a max of (\d+) players online:\s*(.*)$/im.exec(plain);
  if (!match) return [];

  // The count the server reports is authoritative. When it reports zero
  // players the trailing text must not be mistaken for a player name.
  const reported = Number.parseInt(match[1] ?? '0', 10);
  if (!Number.isFinite(reported) || reported === 0) return [];

  const names = (match[3] ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name.length > 0 && /^[A-Za-z0-9_]{1,16}$/.test(name));

  return names.slice(0, reported);
}

/**
 * Reads the number of online players from the answer of the `list` command.
 *
 * Returns null when the server did not answer, so an unreadable value is
 * never reported as zero.
 */
export function parsePlayerCount(response: string): number | null {
  const plain = stripAnsi(response);
  const match = /There are (\d+) of a max of (\d+) players online/i.exec(plain);
  if (!match) return null;
  const value = Number.parseInt(match[1] ?? '', 10);
  return Number.isFinite(value) ? value : null;
}

/**
 * Extracts the Java version from the JVM description.
 *
 * Paper prints: "Running Java 25 (OpenJDK 64-Bit Server VM 25.0.5.1+2-LTS;
 * Eclipse Adoptium Temurin-25.0.5.1+2)". The architecture "64-Bit" must not
 * be mistaken for a version, so the version behind "Server VM" is preferred.
 */
export function extractJavaVersion(description: string, fallback: string): string | null {
  const jvm = /Server VM\s+([\d][\w.+-]*)/.exec(description);
  if (jvm?.[1]) return jvm[1].replace(/-LTS$/i, '');

  const version = /(\d+(?:\.\d+)+(?:[-+][\w.]+)?)/.exec(description);
  if (version?.[1]) return version[1];

  return fallback.length > 0 ? fallback : null;
}

/** Facts the server prints about itself when it starts. */
export interface ServerVersionInfo {
  /** The Minecraft version the server runs, e.g. "26.3". */
  minecraftVersion: string | null;
  /** The server software, e.g. "Paper". */
  software: string | null;
  /** The software version, e.g. "26.3-264-main@26e0e63". */
  versionName: string | null;
  /** The Java version the server runs on, e.g. "25.0.5.1+2". */
  javaVersion: string | null;
}

/**
 * Reads the version information from the console output.
 *
 * Paper prints the versions while it starts:
 *   "Starting minecraft server version 26.3"
 *   "This server is running Paper version 26.3-264-main@26e0e63 (...)"
 *   "[bootstrap] Running Java 25 (OpenJDK 64-Bit Server VM 25.0.5.1+2-LTS; ...)"
 */
export function parseServerVersion(lines: readonly string[]): ServerVersionInfo {
  const info: ServerVersionInfo = {
    minecraftVersion: null,
    software: null,
    versionName: null,
    javaVersion: null,
  };

  for (const line of lines) {
    const plain = stripAnsi(line);

    const minecraft = /Starting minecraft server version ([^\s]+)/i.exec(plain);
    if (minecraft?.[1]) info.minecraftVersion = minecraft[1];

    const software = /This server is running (\w+) version ([^\s(]+)/i.exec(plain);
    if (software?.[1]) {
      info.software = software[1];
      info.versionName = software[2] ?? null;
    }

    const java = /Running Java (\S+)\s*\(([^)]+)\)/.exec(plain);
    if (java) {
      info.javaVersion = extractJavaVersion(java[2] ?? '', java[1] ?? '');
    }
  }

  return info;
}
