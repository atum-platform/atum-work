import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { TRANSFORM_PATCHES, TRANSFORM_REPO_PATCHES } from "./atumWorkPatches.mjs";

const webSrc = NodePath.resolve(NodeURL.fileURLToPath(new URL("../src", import.meta.url)));
const repoRoot = NodePath.resolve(webSrc, "../../..");

const toSrcPath = (rel) => NodePath.join(webSrc, rel);
const toRepoPath = (rel) => NodePath.join(repoRoot, rel);

/** Redirected ONLY when `VITE_ATUM_WORK_BUILD=1` (e.g. entry point that eagerly boots Work shell CSS). */
const WORK_ONLY_RESOLVE_OVERRIDES = new Map([
  [toSrcPath("main.tsx"), toSrcPath("atum/overrides/main.tsx")],
]);

/** Thin fork-owned wrappers & small-file overrides that handle both Work and standalone modes at runtime. */
export const RESOLVE_OVERRIDES = new Map([
  [toSrcPath("appInit.tsx"), toSrcPath("atum/overrides/appInit.ts")],
  [toSrcPath("navigationHistory.ts"), toSrcPath("atum/overrides/navigationHistory.ts")],
  [
    toSrcPath("components/chat/TimelinePendingApprovalRow.tsx"),
    toSrcPath("atum/overrides/TimelinePendingApprovalRow.tsx"),
  ],
  [
    toSrcPath("components/settings/LinkAccessPicker.tsx"),
    toSrcPath("atum/overrides/LinkAccessPicker.tsx"),
  ],
  [
    toSrcPath("components/settings/SettingsBreadcrumb.tsx"),
    toSrcPath("atum/overrides/SettingsBreadcrumb.tsx"),
  ],
  [
    toSrcPath("components/threadSidebarWidth.ts"),
    toSrcPath("atum/overrides/threadSidebarWidth.ts"),
  ],
  [toRepoPath("packages/shared/src/keybindings.ts"), toSrcPath("atum/overrides/keybindings.ts")],
  [
    toRepoPath("packages/shared/src/toolActivityCopy.ts"),
    toRepoPath("packages/shared/src/atumToolActivityCopy.ts"),
  ],
  [
    toRepoPath("packages/shared/src/serverSettings.ts"),
    toRepoPath("packages/shared/src/atumServerSettings.ts"),
  ],
  [
    toRepoPath("packages/shared/src/t3McpToolPresentation.ts"),
    toRepoPath("packages/shared/src/atumT3McpToolPresentation.ts"),
  ],
  [
    toRepoPath("packages/shared/src/toolOutput.ts"),
    toRepoPath("packages/shared/src/atumToolOutput.ts"),
  ],
  [
    toRepoPath("packages/shared/src/orchestrationV2PendingBackgroundWork.ts"),
    toRepoPath("packages/shared/src/atumOrchestrationV2PendingBackgroundWork.ts"),
  ],
  [
    toRepoPath("packages/contracts/src/clientRpcPermissions.ts"),
    toRepoPath("packages/shared/src/atumClientRpcPermissions.ts"),
  ],
  [
    toRepoPath("packages/client-runtime/src/state/models.ts"),
    toRepoPath("packages/client-runtime/src/state/atumModels.ts"),
  ],
  [
    toRepoPath("packages/client-runtime/src/rpc/clientGroup.ts"),
    toRepoPath("packages/client-runtime/src/rpc/atumClientGroup.ts"),
  ],
  [
    toRepoPath("packages/client-runtime/src/relay/managedRelayState.ts"),
    toRepoPath("packages/client-runtime/src/relay/atumManagedRelayState.ts"),
  ],
  [
    toRepoPath("packages/client-runtime/src/state/providerInstanceDisplay.ts"),
    toRepoPath("packages/client-runtime/src/state/atumProviderInstanceDisplay.ts"),
  ],
  [
    toRepoPath("packages/client-runtime/src/state/threadTagFilter.ts"),
    toRepoPath("packages/client-runtime/src/state/atumThreadTagFilter.ts"),
  ],
  [
    toRepoPath("packages/client-runtime/src/state/threadShell.ts"),
    toRepoPath("packages/client-runtime/src/state/atumThreadShell.ts"),
  ],
]);

const toKebabCase = (name) => name.replace(/([a-z0-9])([A-Z])/gu, "$1-$2").toLowerCase();

export const BASENAME_HINTS = new Set(
  [...WORK_ONLY_RESOLVE_OVERRIDES.keys(), ...RESOLVE_OVERRIDES.keys()].flatMap((filePath) => {
    const base = NodePath.basename(filePath, NodePath.extname(filePath));
    const kebab = toKebabCase(base);
    return kebab === base ? [base] : [base, kebab];
  }),
);

const TRANSFORM_BY_PATH = new Map([
  ...Object.entries(TRANSFORM_PATCHES).map(([rel, edits]) => [toSrcPath(rel), { rel, edits }]),
  ...Object.entries(TRANSFORM_REPO_PATCHES).map(([rel, edits]) => [
    toRepoPath(rel),
    { rel, edits },
  ]),
]);

const stripQuery = (id) => {
  const queryIndex = id.indexOf("?");
  return queryIndex === -1 ? id : id.slice(0, queryIndex);
};

function matchesAnyHint(source) {
  for (const hint of BASENAME_HINTS) {
    if (source.includes(hint)) return true;
  }
  return false;
}

/**
 * Applies Atum Work web overrides via Vite `resolveId` (thin wrappers in `src/atum/overrides/*`)
 * and strict anchor-verified `transform` seam hooks, keeping upstream `apps/web/src/*` files
 * byte-identical to `v0.1.17`.
 */
export function atumWorkOverridesPlugin({ workBuild = false } = {}) {
  return {
    name: "atum-work-overrides",
    enforce: "pre",
    async resolveId(source, importer, options) {
      if (!importer || !matchesAnyHint(source)) return null;
      const cleanImporter = NodePath.resolve(stripQuery(importer));
      if (/[?&]atum-upstream(?:&|$)/u.test(source)) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      if (!resolved) return null;
      const cleanId = NodePath.resolve(stripQuery(resolved.id));
      const override =
        (workBuild ? WORK_ONLY_RESOLVE_OVERRIDES.get(cleanId) : undefined) ??
        RESOLVE_OVERRIDES.get(cleanId);
      if (!override) return null;
      const queryIndex = resolved.id.indexOf("?");
      const suffix = queryIndex === -1 ? "" : resolved.id.slice(queryIndex);
      // Vite can resolve a cached module URL again with index.html as the importer.
      // Keep a wrapper's original implementation distinct even after that context is lost.
      if (cleanImporter === override) {
        return `${resolved.id}${suffix ? "&" : "?"}atum-upstream`;
      }
      return `${override}${suffix}`;
    },
    load(id) {
      if (id.includes("?")) return null;
      const cleanId = NodePath.resolve(id);
      const entry = TRANSFORM_BY_PATH.get(cleanId);
      if (!entry) return null;
      let next = NodeFS.readFileSync(cleanId, "utf8");
      for (let i = 0; i < entry.edits.length; i += 1) {
        const [target, replacement] = entry.edits[i];
        const offset = next.indexOf(target);
        if (offset < 0 || next.indexOf(target, offset + target.length) >= 0) {
          this.error(
            `[atum-work-overrides] Anchor #${i + 1} must match exactly once in ${entry.rel}: ${JSON.stringify(target.slice(0, 80))}`,
          );
        }
        next = next.replace(target, () => replacement);
      }
      return { code: next, map: null };
    },
  };
}
