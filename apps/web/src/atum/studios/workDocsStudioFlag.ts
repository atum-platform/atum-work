/**
 * `work.docsStudio.betterOffice` (default off until BO-PROOF; on with localStorage "1" or
 * `VITE_WORK_DOCS_STUDIO_BETTER_OFFICE=1`) and the per-file fallback counter the EigenPal removal
 * gate reads (plan 6.1): a refused file counts once and stays on the backup editor.
 */
export const WORK_DOCS_STUDIO_FLAG = "work.docsStudio.betterOffice";
export const WORK_DOCS_STUDIO_FALLBACK_COUNT_KEY = "work.docsStudio.fallbackCount";

let override: boolean | undefined;
const refusedFiles = new Set<string>();
let sessionFallbacks = 0;

function readStorage(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function enabledValue(value: string | null | undefined): boolean {
  return value === "1" || value?.toLowerCase() === "true";
}

export function isWorkDocsStudioEnabled(): boolean {
  if (override !== undefined) return override;
  const stored = readStorage(WORK_DOCS_STUDIO_FLAG);
  if (stored !== null) return enabledValue(stored);
  return enabledValue(import.meta.env.VITE_WORK_DOCS_STUDIO_BETTER_OFFICE as string | undefined);
}

export function setWorkDocsStudioFlagForTests(value: boolean | undefined): void {
  override = value;
}

/** The studio refused this file; it opens in the backup editor from now on. Counted once per file. */
export function recordWorkDocsStudioFallback(fileKey: string): void {
  if (refusedFiles.has(fileKey)) return;
  refusedFiles.add(fileKey);
  sessionFallbacks += 1;
  try {
    const previous = Number(readStorage(WORK_DOCS_STUDIO_FALLBACK_COUNT_KEY) ?? "0");
    globalThis.localStorage?.setItem(
      WORK_DOCS_STUDIO_FALLBACK_COUNT_KEY,
      String((Number.isFinite(previous) ? previous : 0) + 1),
    );
  } catch {
    // The in-memory count still holds for this session.
  }
}

export function hasWorkDocsStudioRefused(fileKey: string): boolean {
  return refusedFiles.has(fileKey);
}

/** Fallbacks across launches (local storage), never below this session's own count. */
export function workDocsStudioFallbackCount(): number {
  const stored = Number(readStorage(WORK_DOCS_STUDIO_FALLBACK_COUNT_KEY) ?? "0");
  return Math.max(Number.isFinite(stored) ? stored : 0, sessionFallbacks);
}

export function resetWorkDocsStudioFallbacksForTests(): void {
  refusedFiles.clear();
  sessionFallbacks = 0;
  try {
    globalThis.localStorage?.removeItem(WORK_DOCS_STUDIO_FALLBACK_COUNT_KEY);
  } catch {
    // Nothing stored.
  }
}
