/**
 * `work.designStudio.htmlEdit` (plan 6.3 G-7): Work's HTML design editor, off until fixture S
 * passes in a packaged build (localStorage "1" or `VITE_WORK_DESIGN_STUDIO_HTML_EDIT=1`). With
 * it off, `.html` opens in upstream's page preview exactly as before; `.svg` is never editable
 * here (G-8).
 */
export const WORK_DESIGN_STUDIO_FLAG = "work.designStudio.htmlEdit";

let override: boolean | undefined;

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

export function isWorkDesignStudioEnabled(): boolean {
  if (override !== undefined) return override;
  const stored = readStorage(WORK_DESIGN_STUDIO_FLAG);
  if (stored !== null) return enabledValue(stored);
  return enabledValue(import.meta.env.VITE_WORK_DESIGN_STUDIO_HTML_EDIT as string | undefined);
}

export function setWorkDesignStudioFlagForTests(value: boolean | undefined): void {
  override = value;
}

/** `.html` and `.htm` only. `.svg` stays view-only with agent edits (G-8). */
export function isEditableWorkHtml(relativePath: string): boolean {
  return /\.html?$/iu.test(relativePath);
}
