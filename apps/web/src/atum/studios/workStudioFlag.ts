export function readStorage(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** Either a build-wide or a local opt-out disables a default-on Work studio. */
export function workStudioEnabled(key: string, buildValue: string | undefined): boolean {
  const disabled = (value: string | null | undefined) =>
    value === "0" || value?.toLowerCase() === "false";
  return !disabled(buildValue) && !disabled(readStorage(key));
}

function enabledValue(value: string | null | undefined): boolean {
  return value === "1" || value?.toLowerCase() === "true";
}

interface WorkStudioFlagController {
  readonly isEnabled: () => boolean;
  readonly setForTests: (value: boolean | undefined) => void;
  readonly recordFallback: (fileKey: string) => void;
  readonly hasRefused: (fileKey: string) => boolean;
  readonly fallbackCount: () => number;
  readonly resetFallbacksForTests: () => void;
}

function createWorkStudioFlag(
  flagKey: string,
  fallbackCountKey: string,
  readBuildValue: () => string | undefined,
): WorkStudioFlagController {
  let override: boolean | undefined;
  const refusedFiles = new Set<string>();
  let sessionFallbacks = 0;

  return {
    isEnabled: () => override ?? workStudioEnabled(flagKey, readBuildValue()),
    setForTests: (value) => {
      override = value;
    },
    recordFallback: (fileKey) => {
      if (refusedFiles.has(fileKey)) return;
      refusedFiles.add(fileKey);
      sessionFallbacks += 1;
      try {
        const previous = Number(readStorage(fallbackCountKey) ?? "0");
        globalThis.localStorage?.setItem(
          fallbackCountKey,
          String((Number.isFinite(previous) ? previous : 0) + 1),
        );
      } catch {
        // The in-memory count still holds for this session.
      }
    },
    hasRefused: (fileKey) => refusedFiles.has(fileKey),
    fallbackCount: () => {
      const stored = Number(readStorage(fallbackCountKey) ?? "0");
      return Math.max(Number.isFinite(stored) ? stored : 0, sessionFallbacks);
    },
    resetFallbacksForTests: () => {
      refusedFiles.clear();
      sessionFallbacks = 0;
      try {
        globalThis.localStorage?.removeItem(fallbackCountKey);
      } catch {
        // Nothing stored.
      }
    },
  };
}

export const WORK_DOCS_STUDIO_FLAG = "work.docsStudio.betterOffice";
export const WORK_DOCS_STUDIO_FALLBACK_COUNT_KEY = "work.docsStudio.fallbackCount";
const docsFlag = createWorkStudioFlag(
  WORK_DOCS_STUDIO_FLAG,
  WORK_DOCS_STUDIO_FALLBACK_COUNT_KEY,
  () => import.meta.env.VITE_WORK_DOCS_STUDIO_BETTER_OFFICE as string | undefined,
);
export const isWorkDocsStudioEnabled = docsFlag.isEnabled;
export const setWorkDocsStudioFlagForTests = docsFlag.setForTests;
export const recordWorkDocsStudioFallback = docsFlag.recordFallback;
export const hasWorkDocsStudioRefused = docsFlag.hasRefused;
export const workDocsStudioFallbackCount = docsFlag.fallbackCount;
export const resetWorkDocsStudioFallbacksForTests = docsFlag.resetFallbacksForTests;

export const WORK_SHEETS_STUDIO_FLAG = "work.sheetsStudio.betterOffice";
export const WORK_SHEETS_STUDIO_FALLBACK_COUNT_KEY = "work.sheetsStudio.fallbackCount";
const sheetsFlag = createWorkStudioFlag(
  WORK_SHEETS_STUDIO_FLAG,
  WORK_SHEETS_STUDIO_FALLBACK_COUNT_KEY,
  () => import.meta.env.VITE_WORK_SHEETS_STUDIO_BETTER_OFFICE as string | undefined,
);
export const isWorkSheetsStudioEnabled = sheetsFlag.isEnabled;
export const setWorkSheetsStudioFlagForTests = sheetsFlag.setForTests;
export const recordWorkSheetsStudioFallback = sheetsFlag.recordFallback;
export const hasWorkSheetsStudioRefused = sheetsFlag.hasRefused;
export const workSheetsStudioFallbackCount = sheetsFlag.fallbackCount;
export const resetWorkSheetsStudioFallbacksForTests = sheetsFlag.resetFallbacksForTests;

export const WORK_SLIDES_STUDIO_FLAG = "work.slidesStudio.betterOffice";
export const WORK_SLIDES_STUDIO_FALLBACK_COUNT_KEY = "work.slidesStudio.fallbackCount";
export const WORK_SLIDES_STUDIO_LEVEL2_FLAG = "work.slidesStudio.canvasEditing";
const slidesFlag = createWorkStudioFlag(
  WORK_SLIDES_STUDIO_FLAG,
  WORK_SLIDES_STUDIO_FALLBACK_COUNT_KEY,
  () => import.meta.env.VITE_WORK_SLIDES_STUDIO_BETTER_OFFICE as string | undefined,
);
export const isWorkSlidesStudioEnabled = slidesFlag.isEnabled;
export const setWorkSlidesStudioFlagForTests = slidesFlag.setForTests;
export const recordWorkSlidesStudioFallback = slidesFlag.recordFallback;
export const hasWorkSlidesStudioRefused = slidesFlag.hasRefused;
export const workSlidesStudioFallbackCount = slidesFlag.fallbackCount;
export const resetWorkSlidesStudioFallbacksForTests = slidesFlag.resetFallbacksForTests;

let slidesLevel2Override: boolean | undefined;

/** Level 2 canvas editing (slide and object insertion), on only with the studio itself. */
export function isWorkSlidesCanvasEditingEnabled(): boolean {
  if (slidesLevel2Override !== undefined) return slidesLevel2Override;
  return enabledValue(readStorage(WORK_SLIDES_STUDIO_LEVEL2_FLAG));
}

export function setWorkSlidesCanvasEditingForTests(value: boolean | undefined): void {
  slidesLevel2Override = value;
}
