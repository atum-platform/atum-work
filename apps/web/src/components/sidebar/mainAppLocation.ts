import { useNavigate, useRouter, type AnyRouter } from "@tanstack/react-router";

import {
  readStoredSettingsReturnHref,
  reportSettingsClosedToHost,
  storeSettingsReturnHref,
} from "../../atum/hostSettings";
import { GUEST_PAGE_PATH } from "../../guestPage";
import { withoutAssistantCitationHash } from "../../lib/assistantCitationNavigation";
import { resolveThreadRouteTarget, type ThreadRouteTarget } from "../../threadRoutes";

/** Settings and Usage open as modals over the last main-app view. */
export function isAppModalPage(pathname: string) {
  return pathname === "/settings" || pathname.startsWith("/settings/") || pathname === "/usage";
}

export function isSidebarUtilityPage(pathname: string) {
  return (
    pathname.startsWith("/projects/") ||
    pathname === "/pull-requests" ||
    pathname === "/issues" ||
    pathname === "/workflows"
  );
}

// Pages the root route always renders without the app shell, so they are never
// a page to return to. Other paths seen before auth or on a prompt-link landing
// are still recorded; they are real app URLs, so returning to one is harmless.
const SHELL_LESS_PATHS = new Set(["/pair", "/connect", "/connect-agent", GUEST_PAGE_PATH]);

let mainAppHref: string | null = null;
let appModalReturnHref: string | null = null;
let appModalReturnHistoryIndex: number | null = null;
let appModalReturnThreadTarget: ThreadRouteTarget | null = null;
let initialHistoryIndex = 0;
// An intentional Settings close waiting to land on its target: `href` is that target, or null when
// the close fell back to the app root (which may redirect), so the first main-app page counts.
let pendingSettingsCloseReport: { readonly href: string | null } | null = null;

/** A new Settings dialog supersedes any close report still waiting from an earlier one. */
export function clearPendingSettingsCloseReport() {
  pendingSettingsCloseReport = null;
}

function settlePendingSettingsCloseReport(pathname: string, href: string) {
  const pending = pendingSettingsCloseReport;
  // A modal page, or the stop before the return entry that a history step passes through, is not
  // where the close lands; keep waiting.
  if (!pending || isAppModalPage(pathname)) return;
  if (pending.href !== null && pending.href !== href) return;
  pendingSettingsCloseReport = null;
  reportSettingsClosedToHost();
}

// Only a same-origin app path that is not itself a modal or shell-less page is a place to return to.
export function acceptStoredReturnHref(stored: string | null): string | null {
  if (!stored || !stored.startsWith("/") || stored.startsWith("//") || stored.includes("\\"))
    return null;
  let pathname: string;
  try {
    pathname = new URL(stored, "http://atum.invalid").pathname;
  } catch {
    return null;
  }
  return isAppModalPage(pathname) || SHELL_LESS_PATHS.has(pathname) ? null : stored;
}

/** Remembers where Settings, Usage, and the utility pages lead back to. */
export function startMainAppLocationTracking(router: AnyRouter): () => void {
  initialHistoryIndex = router.state.location.state.__TSR_index;
  const record = () => {
    const { pathname } = router.state.location;
    settlePendingSettingsCloseReport(
      pathname,
      withoutAssistantCitationHash(router.state.location.href),
    );
    if (isAppModalPage(pathname) || SHELL_LESS_PATHS.has(pathname)) return;
    const href = withoutAssistantCitationHash(router.state.location.href);
    appModalReturnHref = href;
    // Atum: a sign-in can reload the view while Settings is open; keep the way back for that reload.
    storeSettingsReturnHref(href);
    // Only an entry that is exactly the return location can be stepped back to.
    appModalReturnHistoryIndex =
      href === router.state.location.href ? router.state.location.state.__TSR_index : null;
    appModalReturnThreadTarget = resolveThreadRouteTarget(
      router.state.matches.at(-1)?.params ?? {},
    );
    if (!isSidebarUtilityPage(pathname)) mainAppHref = href;
  };
  record();
  // A document that starts on Settings (a sign-in reload) reads back the return location once.
  if (appModalReturnHref === null && isAppModalPage(router.state.location.pathname)) {
    const stored = acceptStoredReturnHref(readStoredSettingsReturnHref());
    if (stored) {
      appModalReturnHref = stored;
      appModalReturnHistoryIndex = null;
      const storedPathname = new URL(stored, "http://atum.invalid").pathname;
      if (!isSidebarUtilityPage(storedPathname)) mainAppHref = stored;
    }
  }
  return router.subscribe("onResolved", record);
}

/** The thread Settings or Usage opened over, for views mounted while the modal is open. */
export function getAppModalReturnThreadTarget() {
  return appModalReturnThreadTarget;
}

export function useNavigateToMainApp() {
  const navigate = useNavigate();
  return () => navigate({ href: mainAppHref ?? "/" });
}

/**
 * Leaves Settings or Usage for the page that opened it. With `reportClose`, the Atum host is told
 * once, after the router resolves on that page (never on the intermediate history stop).
 */
export function useCloseAppModal() {
  const navigate = useNavigate();
  const router = useRouter();
  return (options?: { readonly reportClose?: boolean }) => {
    const target = appModalReturnHref ?? mainAppHref;
    const href = target ?? "/";
    const arm = () => {
      if (options?.reportClose) pendingSettingsCloseReport = { href: target };
    };
    const returnIndex = appModalReturnHistoryIndex ?? 0;
    const steps = router.state.location.state.__TSR_index - returnIndex;
    // Stepping back past this document's first entry reloads the page. Written as a negated
    // comparison so a missing (NaN) history index also falls back to client navigation.
    if (!(returnIndex > initialHistoryIndex && steps > 0)) {
      arm();
      return navigate({ href, replace: true });
    }
    // Go back to the entry before the return page and push it again: only a push drops the
    // modal's entries from forward history, and reusing the old entry avoids a duplicate stop.
    const unsubscribe = router.history.subscribe(() => {
      unsubscribe();
      arm();
      void navigate({ href });
    });
    router.history.go(-(steps + 1));
  };
}
