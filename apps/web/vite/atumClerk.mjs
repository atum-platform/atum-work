import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const webSrc = NodePath.resolve(NodeURL.fileURLToPath(new URL("../src", import.meta.url)));

const connectAuthPath = NodePath.join(webSrc, "cloud/connectAuth.ts");
const clerkRuntimeStubsPath = NodePath.join(webSrc, "atum/clerkRuntimeStubs.tsx");
const CLERK_AUTH_BRIDGE_VIRTUAL_ID = "\0atum-clerk-auth-bridge";

const CLERK_USE_AUTH_IMPORTERS = new Set([
  NodePath.join(webSrc, "components/cloud/ConnectOnboardingDialog.tsx"),
  NodePath.join(webSrc, "components/settings/LabsSettingsPanel.tsx"),
  NodePath.join(webSrc, "components/clerk/T3ConnectSidebarSignIn.tsx"),
  NodePath.join(webSrc, "cloud/useCloudLinkController.ts"),
  NodePath.join(webSrc, "components/HostedEmptyState.tsx"),
  NodePath.join(webSrc, "components/mcp/UseInAnotherAppDialog.tsx"),
  NodePath.join(webSrc, "components/onboarding/WelcomePage.tsx"),
]);

const WORK_STUB_TARGETS = new Set([
  NodePath.join(webSrc, "components/clerk/clerkLoadFailure.ts"),
  NodePath.join(webSrc, "components/clerk/T3ConnectAccountPages.tsx"),
  NodePath.join(webSrc, "components/clerk/useT3ConnectAuthPrompt.tsx"),
  NodePath.join(webSrc, "components/clerk/T3ConnectSidebarSignIn.tsx"),
  NodePath.join(webSrc, "components/sourceControlAppAccessToast.ts"),
  NodePath.join(webSrc, "components/SourceControlAppAccessNotice.tsx"),
  NodePath.join(webSrc, "components/settings/MobileAppSettingsRow.tsx"),
]);

const stripQuery = (id) => {
  const queryIndex = id.indexOf("?");
  return queryIndex === -1 ? id : id.slice(0, queryIndex);
};

/**
 * Redirects Clerk UI hooks/stubs and forge-app/mobile-app UI rows in `VITE_ATUM_WORK_BUILD=1`
 * builds to Atum's thin runtime stubs, keeping upstream Clerk and settings files unmodified.
 */
export function atumClerkPlugin() {
  return {
    name: "atum-clerk-stubs",
    enforce: "pre",
    async resolveId(source, importer, options) {
      if (!importer) return null;
      const cleanImporter = NodePath.resolve(stripQuery(importer));
      if (cleanImporter === clerkRuntimeStubsPath) {
        return null;
      }
      if (source === "@clerk/react" && CLERK_USE_AUTH_IMPORTERS.has(cleanImporter)) {
        return CLERK_AUTH_BRIDGE_VIRTUAL_ID;
      }
      if (
        !source.includes("clerkLoadFailure") &&
        !source.includes("T3ConnectAccountPages") &&
        !source.includes("useT3ConnectAuthPrompt") &&
        !source.includes("T3ConnectSidebarSignIn") &&
        !source.includes("sourceControlAppAccessToast") &&
        !source.includes("SourceControlAppAccessNotice") &&
        !source.includes("MobileAppSettingsRow")
      ) {
        return null;
      }
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      if (!resolved) return null;
      const cleanId = NodePath.resolve(stripQuery(resolved.id));
      if (!WORK_STUB_TARGETS.has(cleanId)) return null;
      const queryIndex = resolved.id.indexOf("?");
      const suffix = queryIndex === -1 ? "" : resolved.id.slice(queryIndex);
      return `${clerkRuntimeStubsPath}${suffix}`;
    },
    load(id) {
      if (id === CLERK_AUTH_BRIDGE_VIRTUAL_ID) {
        return `export * from "@clerk/react";\nexport { useConnectAuth as useAuth } from ${JSON.stringify(connectAuthPath)};\n`;
      }
      return null;
    },
  };
}
