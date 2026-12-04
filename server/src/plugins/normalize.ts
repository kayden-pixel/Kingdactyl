/**
 * Normalisation helpers for third-party marketplace payloads.
 *
 * Modrinth and CurseForge both omit fields that their documentation marks as
 * optional. Their TypeScript shapes are therefore optimistic: a response can
 * legally arrive without `game_versions`, without `categories` or without any
 * files at all. Every provider response is normalised through these helpers
 * before it leaves the API boundary, so the panel and the frontend only ever
 * see fully populated arrays and strings.
 */

/** Coerces an unknown value into an array of non-empty strings. */
export function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  for (const entry of value) {
    if (typeof entry === 'string') {
      const trimmed = entry.trim();
      if (trimmed) result.push(trimmed);
    } else if (typeof entry === 'number' && Number.isFinite(entry)) {
      result.push(String(entry));
    }
  }
  return result;
}

/** Coerces an unknown value into a finite number. */
export function toNumber(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

/** Coerces an unknown value into trimmed text. */
export function toText(value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return fallback;
}

/** Coerces an unknown value into text or null. */
export function toTextOrNull(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() === '' ? null : value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

/** Coerces an unknown value into an array of plain objects. */
export function toObjectArray(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (entry): entry is Record<string, unknown> =>
      typeof entry === 'object' && entry !== null && !Array.isArray(entry),
  );
}
