export * from "../../components/threadSidebarWidth";

import { resolveInitialThreadSidebarWidth as upstreamResolveInitialThreadSidebarWidth } from "../../components/threadSidebarWidth";

// Atum's left panel matches Chats' 260px card plus the 8px panel gutter.
const ATUM_THREAD_SIDEBAR_DEFAULT_WIDTH = 268;

export function resolveInitialThreadSidebarWidth(
  storedWidth: number | null,
  atumBuild = import.meta.env.VITE_ATUM_WORK_BUILD === "1",
): number {
  if (storedWidth !== null) return upstreamResolveInitialThreadSidebarWidth(storedWidth);
  return atumBuild
    ? ATUM_THREAD_SIDEBAR_DEFAULT_WIDTH
    : upstreamResolveInitialThreadSidebarWidth(null);
}
