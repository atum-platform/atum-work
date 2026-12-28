/** Launch-time opaque `ownerToken` fence (§3.4). */

export interface OwnerTokenStorage {
  readonly getOwnerToken: () => Promise<string | null> | string | null;
  readonly setOwnerToken: (token: string) => Promise<void> | void;
  readonly clearOwnerToken: () => Promise<void> | void;
}

export type LaunchOwnerFenceResult =
  | { readonly status: "allowed"; readonly firstBind: boolean }
  | { readonly status: "blocked_invalid_token" }
  | { readonly status: "blocked_owner_mismatch" };

/**
 * Rejects blank tokens and raw Matrix user IDs (`@localpart:homeserver`) so an
 * account identifier can never accidentally be stored as the opaque owner token.
 */
function isValidOpaqueOwnerToken(token: unknown): token is string {
  if (typeof token !== "string") return false;
  const trimmed = token.trim();
  if (trimmed.length === 0) return false;
  if (trimmed.startsWith("@") && trimmed.includes(":")) return false;
  return true;
}

/**
 * Launch-time fence (§3.4): compares the native-supplied opaque `ownerToken`
 * against the last bound token BEFORE `startup.ts` is imported.
 *
 * On mismatch: does NOT allow startup to proceed and requests native cleanup.
 */
export async function checkLaunchOwnerFence(options: {
  readonly isCurrent?: () => boolean;
  readonly incomingOwnerToken: unknown;
  readonly storage: OwnerTokenStorage;
  readonly onCleanupRequired?: (reason: "owner_mismatch") => void;
}): Promise<LaunchOwnerFenceResult> {
  if (!isValidOpaqueOwnerToken(options.incomingOwnerToken)) {
    return { status: "blocked_invalid_token" };
  }
  const incoming = options.incomingOwnerToken.trim();
  const storedRaw = await options.storage.getOwnerToken();
  if (options.isCurrent?.() === false) return { status: "blocked_invalid_token" };
  const stored = storedRaw === null ? null : storedRaw.trim();

  if (stored === null) {
    await options.storage.setOwnerToken(incoming);
    return { status: "allowed", firstBind: true };
  }

  if (stored === incoming) {
    return { status: "allowed", firstBind: false };
  }

  // Foreign owner token: refuse to start and ask native to run fail-closed cleanup.
  options.onCleanupRequired?.("owner_mismatch");
  return { status: "blocked_owner_mismatch" };
}
