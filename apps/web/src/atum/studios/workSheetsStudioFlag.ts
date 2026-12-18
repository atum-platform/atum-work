import { readStorage, workStudioEnabled } from "./workStudioFlag";

export const WORK_SHEETS_STUDIO_FLAG = "work.sheetsStudio.betterOffice";
export const WORK_SHEETS_STUDIO_FALLBACK_COUNT_KEY = "work.sheetsStudio.fallbackCount";

let override: boolean | undefined;
const refusedFiles = new Set<string>();
let sessionFallbacks = 0;

export function isWorkSheetsStudioEnabled(): boolean {
  return (
    override ??
    workStudioEnabled(
      WORK_SHEETS_STUDIO_FLAG,
      import.meta.env.VITE_WORK_SHEETS_STUDIO_BETTER_OFFICE as string | undefined,
    )
  );
}

export function setWorkSheetsStudioFlagForTests(value: boolean | undefined): void {
  override = value;
}

/** The studio refused this file; it opens read-only from now on. Counted once per file. */
export function recordWorkSheetsStudioFallback(fileKey: string): void {
  if (refusedFiles.has(fileKey)) return;
  refusedFiles.add(fileKey);
  sessionFallbacks += 1;
  try {
    const previous = Number(readStorage(WORK_SHEETS_STUDIO_FALLBACK_COUNT_KEY) ?? "0");
    globalThis.localStorage?.setItem(
      WORK_SHEETS_STUDIO_FALLBACK_COUNT_KEY,
      String((Number.isFinite(previous) ? previous : 0) + 1),
    );
  } catch {
    // The in-memory count still holds for this session.
  }
}

export function hasWorkSheetsStudioRefused(fileKey: string): boolean {
  return refusedFiles.has(fileKey);
}

/** Fallbacks across launches (local storage), never below this session's own count. */
export function workSheetsStudioFallbackCount(): number {
  const stored = Number(readStorage(WORK_SHEETS_STUDIO_FALLBACK_COUNT_KEY) ?? "0");
  return Math.max(Number.isFinite(stored) ? stored : 0, sessionFallbacks);
}

export function resetWorkSheetsStudioFallbacksForTests(): void {
  refusedFiles.clear();
  sessionFallbacks = 0;
  try {
    globalThis.localStorage?.removeItem(WORK_SHEETS_STUDIO_FALLBACK_COUNT_KEY);
  } catch {
    // Nothing stored.
  }
}
