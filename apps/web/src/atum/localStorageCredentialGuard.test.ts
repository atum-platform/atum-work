// oxlint-disable effecttsgo/node-builtin-import -- This test reads the web source tree to audit storage keys.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { describe, expect, it } from "vite-plus/test";

const WEB_SRC_DIR = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "..",
);

/**
 * Non-`localStorage` `t3code:*` identifiers used by `apps/web/src/`.
 * IndexedDB databases (`t3code:connection-runtime`, `t3code:cloud-auth`, `t3code:project-favicons`)
 * are wiped on Desktop's narrowed `credentials` clear, and `sessionStorage` / DOM event names
 * never persist credentials in `localStorage`.
 */
const NON_LOCAL_STORAGE_T3CODE_IDENTIFIERS: ReadonlySet<string> = new Set([
  // IndexedDB database names (wiped on Desktop `credentials` scope).
  "t3code:cloud-auth",
  "t3code:connection-runtime",
  "t3code:project-favicons",
  // `sessionStorage` keys (tab-lifetime only).
  "t3code:boot-failed-at",
  "t3code:browser-traces:unsent",
  "t3code:chunk-load-reloaded",
  "t3code:work-window-id:v1",
  // CustomEvent / BroadcastChannel names.
  "t3code:focus-composer",
  "t3code:github-routing-changed",
  "t3code:local_storage_change",
  "t3code:preview-action",
]);

/**
 * Pinned allowlist of `t3code:*` `localStorage` keys/prefixes in `apps/web/src/`.
 * Desktop's narrowed `credentials` wipe keeps `localStorage`, so audit every new key here.
 */
const PINNED_T3CODE_LOCAL_STORAGE_KEYS: ReadonlyArray<string> = [
  "t3code:analytics-device-id",
  "t3code:browser-favicons:v1",
  "t3code:browser-history:v1",
  "t3code:client-settings:v1",
  "t3code:closed-views:v2",
  "t3code:composer-drafts:v1",
  "t3code:connect-devices-seen-through",
  "t3code:connect-onboarding-opt-out:v1",
  "t3code:default-appearance-applied:v1:",
  "t3code:default-theme-applied:v2:",
  "t3code:desktop-welcome-sign-in-skipped:v1",
  "t3code:diff-file-tree-width",
  "t3code:diff-panel-state:v1",
  "t3code:dismissed-app-modal-entries",
  "t3code:dismissed-manual-update",
  "t3code:environment-themes:v1",
  "t3code:fallback-notice-dismissed:",
  "t3code:github-routing:",
  "t3code:host-pressure-dismissals",
  "t3code:issue-panel-width",
  "t3code:last-editor",
  "t3code:last-enabled-project-grouping-mode",
  "t3code:last-invoked-script-by-project",
  "t3code:last-used-project:v1",
  "t3code:permission-update:v1:",
  "t3code:presentation-slide-state:v1",
  "t3code:preview-panel-width",
  "t3code:preview-panel-width:",
  "t3code:prompt-link-opener",
  "t3code:prompt-stash:v1",
  "t3code:prompt-stash:v2",
  "t3code:pull-request-comment-filter:v1",
  "t3code:pull-request-panel-width",
  "t3code:pull-request-review-drafts:v1",
  "t3code:remote-open-hint-seen",
  "t3code:renderer-state:v3",
  "t3code:renderer-state:v4",
  "t3code:renderer-state:v5",
  "t3code:renderer-state:v6",
  "t3code:renderer-state:v7",
  "t3code:renderer-state:v8",
  "t3code:resume-compaction-dismissed:",
  "t3code:right-panel-state:v2",
  "t3code:sidebar:collapsed-groups",
  "t3code:sidebar:settled-expanded",
  "t3code:sidebar:snoozed-expanded",
  "t3code:sidebar:working-expanded",
  "t3code:snap-shot-setup-resume:v1",
  "t3code:terminal-state:v1",
  "t3code:theme",
  "t3code:theme-appearance-mode",
  "t3code:theme-follow-system",
  "t3code:theme-halves:v1",
  "t3code:themes:v1",
  "t3code:thread-details-expanded:v1:",
  "t3code:thread-details:collapsed-limits:",
  "t3code:thread-search-history:v1",
  "t3code:thread-triage-outbox",
  "t3code:typography-advanced",
  "t3code:ui-state:v1",
  "t3code:update-everything-result:v1",
  "t3code:usage-page-preferences:v1",
  "t3code:version-mismatch-dismissals:v1",
  "t3code:view-state-import-pending:v1",
  "t3code:voice-cleanup-grant:v1",
  "t3code:voice-raw-audio:v1",
  "t3code:welcome-import-selection:",
  "t3code:worktree-repository-choices:v1",
];

const CREDENTIAL_KEY_PATTERN =
  /token|secret|password|credential|pairing|dpop|session|cookie|auth|bearer|private.?key/iu;

function walkProductionSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = NodePath.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkProductionSourceFiles(fullPath));
      continue;
    }
    if (!entry.isFile()) continue;
    if (!entry.name.endsWith(".ts") && !entry.name.endsWith(".tsx")) continue;
    if (entry.name.includes(".test.") || entry.name.includes(".spec.")) continue;
    results.push(fullPath);
  }
  return results;
}

function collectT3CodeLiterals(): string[] {
  const found = new Set<string>();
  const literalPattern = /['"`](t3code:[^'"`$]+)/gu;
  for (const filePath of walkProductionSourceFiles(WEB_SRC_DIR)) {
    const content = NodeFS.readFileSync(filePath, "utf8");
    for (const match of content.matchAll(literalPattern)) {
      const value = match[1];
      if (value) found.add(value);
    }
  }
  return [...found].toSorted();
}

describe("localStorage credential-key guard (W1a §4.2 step 2)", () => {
  it("pins every t3code:* localStorage key in apps/web/src and verifies none holds credentials", () => {
    const allLiterals = collectT3CodeLiterals();
    const localStorageKeys = allLiterals.filter(
      (key) => !NON_LOCAL_STORAGE_T3CODE_IDENTIFIERS.has(key),
    );

    expect(localStorageKeys).toEqual(PINNED_T3CODE_LOCAL_STORAGE_KEYS);

    // Assert none of the localStorage keys looks like a pairing token, bearer token, DPoP key, or session secret.
    const suspicious = localStorageKeys.filter((key) => CREDENTIAL_KEY_PATTERN.test(key));
    expect(suspicious).toEqual([]);

    // Confirm known credential stores live in IndexedDB (not localStorage).
    expect(localStorageKeys).not.toContain("t3code:connection-runtime");
    expect(localStorageKeys).not.toContain("t3code:cloud-auth");
  });
});
