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
  return (
    pathname === "/settings" ||
    pathname.startsWith("/settings/") ||
    pathname === "/usage" ||
    pathname === "/usage/"
  );
}

export function isSidebarUtilityPage(pathname: string) {
  return (
    pathname.startsWith("/projects/") || /^\/(pull-requests|issues|workflows)\/?$/.test(pathname)
  );
}

// Pages the root route always renders without the app shell, so they are never
// a page to return to. Other paths seen before auth or on a prompt-link landing
// are still recorded; they are real app URLs, so returning to one is harmless.
const SHELL_LESS_PATHS = new Set([
  "/pair",
  "/connect",
  "/connect-agent",
  "/approve-agent",
  GUEST_PAGE_PATH,
]);

export function isShellLessPage(pathname: string) {
  return SHELL_LESS_PATHS.has(pathname);
}

let mainAppHref: string | null = null;
let appModalReturnHref: string | null = null;
let appModalReturnHistoryIndex: number | null = null;
let appModalReturnThreadTarget: ThreadRouteTarget | null = null;
let initialHistoryIndex = 0;
let appModalEntryKeys: string[] = [];
// An intentional Settings close waiting to land on its target: `href` is that target, or null when
// the close fell back to the app root (which may redirect), so the first main-app page counts.
let pendingSettingsCloseReport: { readonly href: string | null } | null = null;

/** A new Settings dialog supersedes any close report still waiting from an earlier one. */
export function clearPendingSettingsCloseReport() {
  pendingSettingsCloseReport = null;
}

function settlePendingSettingsCloseReport(pathname: string, href: string) {
  const pending = pendingSettingsCloseReport;
  if (!pending || isAppModalPage(pathname)) return;
  if (pending.href !== null && pending.href !== href) return;
  pendingSettingsCloseReport = null;
  reportSettingsClosedToHost();
}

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
// Modal entries left as forward history when a modal closed on the document's first entry. Kept
// in session storage because going Back past that entry and Forward again reloads the document.
const DISMISSED_APP_MODAL_ENTRIES_KEY = "t3code:dismissed-app-modal-entries";

function readDismissedAppModalEntryKeys(): string[] {
  try {
    const keys: unknown = JSON.parse(
      sessionStorage.getItem(DISMISSED_APP_MODAL_ENTRIES_KEY) ?? "[]",
    );
    return Array.isArray(keys) ? keys.filter((key) => typeof key === "string") : [];
  } catch {
    return [];
  }
}

function dismissAppModalEntries(keys: readonly string[]) {
  const dismissed = [...readDismissedAppModalEntryKeys(), ...keys].slice(-50);
  try {
    sessionStorage.setItem(DISMISSED_APP_MODAL_ENTRIES_KEY, JSON.stringify(dismissed));
  } catch {}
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
    if (isAppModalPage(pathname)) {
      const key = router.state.location.state.__TSR_key;
      if (key) appModalEntryKeys.push(key);
      return;
    }
    if (isShellLessPage(pathname)) return;
    appModalEntryKeys = [];
    const href = withoutAssistantCitationHash(router.state.location.href);
    appModalReturnHref = href;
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
  if (appModalReturnHref === null && isAppModalPage(router.state.location.pathname)) {
    const stored = acceptStoredReturnHref(readStoredSettingsReturnHref());
    if (stored) {
      appModalReturnHref = stored;
      appModalReturnHistoryIndex = null;
      const storedPathname = new URL(stored, "http://atum.invalid").pathname;
      if (!isSidebarUtilityPage(storedPathname)) mainAppHref = stored;
    }
  }
  // Forward onto a dismissed modal returns to the page it closed to instead of reopening it.
  const unsubscribeLoad = router.subscribe("onBeforeLoad", ({ fromLocation, toLocation }) => {
    const key = toLocation.state.__TSR_key;
    if (fromLocation && key && readDismissedAppModalEntryKeys().includes(key)) {
      router.history.go(fromLocation.state.__TSR_index - toLocation.state.__TSR_index);
    }
  });
  const unsubscribeResolved = router.subscribe("onResolved", record);
  return () => {
    unsubscribeLoad();
    unsubscribeResolved();
  };
}

/** The thread Settings or Usage opened over, for views mounted while the modal is open. */
export function getAppModalReturnThreadTarget() {
  return appModalReturnThreadTarget;
}

export function useNavigateToMainApp() {
  const navigate = useNavigate();
  return () => navigate({ href: mainAppHref ?? "/" });
}

/** Leaves Settings or Usage for the page that opened it. */
export function useCloseAppModal() {
  const navigate = useNavigate();
  const router = useRouter();
  return (options?: { readonly reportClose?: boolean }) => {
    const target = appModalReturnHref ?? mainAppHref;
    const href = target ?? "/";
    const arm = () => {
      if (options?.reportClose) pendingSettingsCloseReport = { href: target };
    };
    const returnIndex = appModalReturnHistoryIndex ?? Number.NaN;
    const steps = router.state.location.state.__TSR_index - returnIndex;
    // Written as a negated comparison so a missing (NaN) history index also falls back to
    // client navigation.
    if (!(returnIndex >= initialHistoryIndex && steps > 0)) {
      arm();
      return navigate({ href, replace: true });
    }
    // Stepping back past this document's first entry reloads the page, so return to that entry
    // itself: the modal stays a forward stop rather than becoming a duplicate back stop.
    if (returnIndex === initialHistoryIndex) {
      arm();
      dismissAppModalEntries(appModalEntryKeys);
      return router.history.go(-steps);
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
