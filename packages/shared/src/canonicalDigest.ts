/**
 * Recursively produces a deterministic JSON-serializable structure with sorted
 * object keys and `undefined` properties omitted, suitable for SHA-256 digests.
 */
export function canonicalizeJsonValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    return value.map(canonicalizeJsonValue);
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entryValue]) => entryValue !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  const ordered: Record<string, unknown> = {};
  for (const [key, entryValue] of entries) {
    ordered[key] = canonicalizeJsonValue(entryValue);
  }
  return ordered;
}
