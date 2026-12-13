/**
 * `work.slidesStudio.betterOffice` (off until BO-PROOF; localStorage "1" or
 * `VITE_WORK_SLIDES_STUDIO_BETTER_OFFICE=1`), its per-file fallback counter, and level 2
 * `work.slidesStudio.canvasEditing` (plan 6.3), off until its pointer and round-trip proofs pass.
 */
export const WORK_SLIDES_STUDIO_FLAG = "work.slidesStudio.betterOffice";
export const WORK_SLIDES_STUDIO_FALLBACK_COUNT_KEY = "work.slidesStudio.fallbackCount";
export const WORK_SLIDES_STUDIO_LEVEL2_FLAG = "work.slidesStudio.canvasEditing";

let override: boolean | undefined;
let level2Override: boolean | undefined;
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

export function isWorkSlidesStudioEnabled(): boolean {
  if (override !== undefined) return override;
  const stored = readStorage(WORK_SLIDES_STUDIO_FLAG);
  if (stored !== null) return enabledValue(stored);
  return enabledValue(import.meta.env.VITE_WORK_SLIDES_STUDIO_BETTER_OFFICE as string | undefined);
}

export function setWorkSlidesStudioFlagForTests(value: boolean | undefined): void {
  override = value;
}

/** Level 2 canvas editing (slide and object insertion), on only with the studio itself. */
export function isWorkSlidesCanvasEditingEnabled(): boolean {
  if (level2Override !== undefined) return level2Override;
  return enabledValue(readStorage(WORK_SLIDES_STUDIO_LEVEL2_FLAG));
}

export function setWorkSlidesCanvasEditingForTests(value: boolean | undefined): void {
  level2Override = value;
}

/** The studio refused this file; it opens read-only from now on. Counted once per file. */
export function recordWorkSlidesStudioFallback(fileKey: string): void {
  if (refusedFiles.has(fileKey)) return;
  refusedFiles.add(fileKey);
  sessionFallbacks += 1;
  try {
    const previous = Number(readStorage(WORK_SLIDES_STUDIO_FALLBACK_COUNT_KEY) ?? "0");
    globalThis.localStorage?.setItem(
      WORK_SLIDES_STUDIO_FALLBACK_COUNT_KEY,
      String((Number.isFinite(previous) ? previous : 0) + 1),
    );
  } catch {
    // The in-memory count still holds for this session.
  }
}

export function hasWorkSlidesStudioRefused(fileKey: string): boolean {
  return refusedFiles.has(fileKey);
}

/** Fallbacks across launches (local storage), never below this session's own count. */
export function workSlidesStudioFallbackCount(): number {
  const stored = Number(readStorage(WORK_SLIDES_STUDIO_FALLBACK_COUNT_KEY) ?? "0");
  return Math.max(Number.isFinite(stored) ? stored : 0, sessionFallbacks);
}

export function resetWorkSlidesStudioFallbacksForTests(): void {
  refusedFiles.clear();
  sessionFallbacks = 0;
  try {
    globalThis.localStorage?.removeItem(WORK_SLIDES_STUDIO_FALLBACK_COUNT_KEY);
  } catch {
    // Nothing stored.
  }
}
