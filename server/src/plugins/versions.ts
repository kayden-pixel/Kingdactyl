/**
 * Minecraft version handling for the plugin marketplace.
 *
 * The panel filters plugins by the Minecraft version they support, so the
 * versions have to be ordered the way Minecraft orders them. A plain string
 * comparison would put "1.21.4" above "26.3", which is wrong.
 */

/**
 * Versions the panel always offers, from the oldest supported release up to
 * the current one. Providers add newer versions on top of this list.
 */
export const BASELINE_GAME_VERSIONS: readonly string[] = [
  '1.18',
  '1.18.1',
  '1.18.2',
  '1.19',
  '1.19.1',
  '1.19.2',
  '1.19.3',
  '1.19.4',
  '1.20',
  '1.20.1',
  '1.20.2',
  '1.20.3',
  '1.20.4',
  '1.20.5',
  '1.20.6',
  '1.21',
  '1.21.1',
  '1.21.2',
  '1.21.3',
  '1.21.4',
  '1.21.5',
  '1.21.6',
  '1.21.7',
  '1.21.8',
  '1.21.9',
  '1.21.10',
  '1.21.11',
  '26.1',
  '26.1.1',
  '26.1.2',
  '26.2',
  '26.3',
];

/**
 * Compares two Minecraft versions.
 *
 * Each version is split on dots and compared part by part as a number, so
 * "26.3" is newer than "1.21.11" and "26.1.2" is newer than "26.1".
 * Returns a negative number when `a` is older than `b`.
 */
export function compareGameVersions(a: string, b: string): number {
  const left = a.split('.').map((part) => Number.parseInt(part, 10) || 0);
  const right = b.split('.').map((part) => Number.parseInt(part, 10) || 0);
  const length = Math.max(left.length, right.length);

  for (let index = 0; index < length; index += 1) {
    const leftPart = left[index] ?? 0;
    const rightPart = right[index] ?? 0;
    if (leftPart !== rightPart) return leftPart - rightPart;
  }
  return 0;
}

/**
 * Compares two plugin version numbers such as "1.2.10" or "2.0.0-beta".
 *
 * Numbers are compared part by part, so "1.10.0" is newer than "1.9.0".
 * Returns a negative number when `a` is older than `b`.
 */
export function compareVersionNumbers(a: string, b: string): number {
  const clean = (value: string): string => value.split('-')[0] ?? value;
  const left = clean(a).split('.').map((part) => Number.parseInt(part, 10) || 0);
  const right = clean(b).split('.').map((part) => Number.parseInt(part, 10) || 0);
  const length = Math.max(left.length, right.length);

  for (let index = 0; index < length; index += 1) {
    const leftPart = left[index] ?? 0;
    const rightPart = right[index] ?? 0;
    if (leftPart !== rightPart) return leftPart - rightPart;
  }
  return 0;
}
