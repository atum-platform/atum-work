export const THREAD_SIDEBAR_WIDTH_STORAGE_KEY = "chat_thread_sidebar_width";
const THREAD_SIDEBAR_DEFAULT_WIDTH = 16 * 16;
// Atum's `panels` sidebar keeps its 8px frame gutter inside this width, so 268 draws Chats' 260px list card
// (atum-desktop src/lib/atum-shell-geometry.ts).
const ATUM_THREAD_SIDEBAR_DEFAULT_WIDTH = 268;
const THREAD_SIDEBAR_MIN_WIDTH = 13 * 16;
export const THREAD_MAIN_CONTENT_MIN_WIDTH = 40 * 16;

export function resolveThreadSidebarMinimumWidth(brandWidth: number): number {
  return Math.max(THREAD_SIDEBAR_MIN_WIDTH, Math.ceil(brandWidth));
}

export function resolveThreadSidebarMaximumWidth(
  viewportWidth: number,
  minimumWidth = THREAD_SIDEBAR_MIN_WIDTH,
): number {
  return Math.max(minimumWidth, Math.floor(viewportWidth) - THREAD_MAIN_CONTENT_MIN_WIDTH);
}

export function clampThreadSidebarWidth(
  width: number,
  minimumWidth: number,
  maximumWidth: number,
): number {
  return Math.min(maximumWidth, Math.max(minimumWidth, width));
}

/** The width a dragged sidebar was saved at, or the build's default when nothing was saved or it was reset. */
export function resolveInitialThreadSidebarWidth(
  storedWidth: number | null,
  atumBuild = import.meta.env.VITE_ATUM_WORK_BUILD === "1",
): number {
  if (storedWidth !== null) return Math.max(THREAD_SIDEBAR_MIN_WIDTH, storedWidth);
  return atumBuild ? ATUM_THREAD_SIDEBAR_DEFAULT_WIDTH : THREAD_SIDEBAR_DEFAULT_WIDTH;
}
