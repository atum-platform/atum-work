// Atum Work graft: the locked English copy of the JS overlay (P1-E lock, 2026-12-21,
// `locked-copy-work-mobile-graft-20261221.md` §2 and §4B). English only in Phase 1 (plan §3.5).
// Every string is verbatim from the lock, including curly apostrophes (U+2019) and the ellipsis
// (U+2026). Do not edit or add strings here without a new copy lock; `copy.test.ts` pins them.

/* oxlint-disable t3code/no-untranslated-copy -- locked English copy; the graft loads no catalogs in Phase 1 (§3.5) */
export const ATUM_MOBILE_GRAFT_EN_COPY = Object.freeze({
  // Reused pinned design keys (§2A).
  loading: "Loading…",
  refresh: "Refresh",
  tryAgain: "Try again",
  retry: "Retry",
  reconnect: "Reconnect",
  reconnecting: "Reconnecting…",
  close: "Close",
  dismiss: "Dismiss",
  offline: "Offline",
  unavailable: "Unavailable",
  rateLimited: "Too many attempts. Wait a moment and try again.",
  linkHeld: "This link can’t be opened on iPhone yet.",
  // Reused WorkPendingCopy keys (§2B).
  yourMacs: "Your Macs",
  online: "Online",
  asleep: "Asleep",
  updateNeeded: "Update needed",
  restricted: "Restricted",
  noMacTitle: "No Mac connected",
  noMacBody:
    "Install Atum on your Mac and sign in with the same account to follow and approve your personal Work threads from iPhone.",
  macOfflineTitle: (host: string) => `${host} is offline`,
  macOfflineBody:
    "Threads stay private on your Mac and aren’t stored on iPhone while it’s offline.",
  macAsleepTitle: (host: string) => `${host} is asleep`,
  macAsleepBody: "Wake your Mac with Atum open to view and answer its Work threads.",
  macNeedsUpdateTitle: (host: string) => `Update Atum on ${host}`,
  macNeedsUpdateBody:
    "This Mac needs a newer version of Atum before you can view or approve Work threads from iPhone.",
  macRestrictedTitle: (host: string) => `Unavailable on ${host}`,
  macRestrictedBody:
    "This Mac is managed by an organization, so its Work threads can’t be accessed from Personal mode on iPhone.",
  featureUnavailableTitle: "Work isn’t available for this account",
  featureUnavailableBody: "Work on iPhone isn’t turned on for this account right now.",
  macUnreachableTitle: (host: string) => `Couldn’t reach ${host}`,
  macUnreachableBody: "Make sure your Mac is awake, connected to the internet, and running Atum.",
  phoneOfflineTitle: "You’re offline",
  phoneOfflineBody: "Check your internet connection to view your Mac’s Work threads.",
  genericTitle: "Something went wrong",
  genericBody: "Couldn’t load Work right now. Try again in a moment.",
  // Net-new locked graft keys (§3).
  signedOutTitle: (host: string) => `${host} signed this phone out of Work`,
  signedOutBody: "Reconnect when you’re ready to use Work on this Mac again.",
  verifyFailedTitle: (host: string) => `Couldn’t verify this iPhone with ${host}`,
  verifyFailedBody:
    "Try reconnecting in a moment. If this keeps happening, share the code below when asking for help.",
  diagnosticCode: (code: string) => `Code: ${code}`,
  clockSkewTitle: "Check this iPhone’s date and time",
  clockSkewBody: "Turn on Set Automatically in iPhone Settings, then return to Atum to reconnect.",
  previewOnMacTitle: "Previews open on your Mac",
  previewOnMacBody: "Open this preview in Atum on your Mac.",
  openOnMac: "Open on your Mac",
} as const);

export type AtumMobileGraftCopy = typeof ATUM_MOBILE_GRAFT_EN_COPY;
