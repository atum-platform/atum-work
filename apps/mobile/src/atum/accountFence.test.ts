import { describe, expect, it, vi } from "vite-plus/test";

import { checkLaunchOwnerFence, type OwnerTokenStorage } from "./accountFence";
import { disposeGraftFoundation, disposeOnFoundationReplace } from "../lib/foundation-fast-refresh";
import { setAtumGraftMode } from "./peers.logic";

function createMemoryOwnerStorage(initial: string | null = null): OwnerTokenStorage & {
  readCurrent: () => string | null;
} {
  let token = initial;
  return {
    getOwnerToken: () => token,
    setOwnerToken: (next) => {
      token = next;
    },
    clearOwnerToken: () => {
      token = null;
    },
    readCurrent: () => token,
  };
}

describe("accountFence", () => {
  it("allows first bind and matching opaque ownerToken, blocks mismatch & Matrix IDs before startup", async () => {
    const storage = createMemoryOwnerStorage();
    const onCleanup = vi.fn();

    // Rejects blank and raw Matrix IDs
    expect(
      await checkLaunchOwnerFence({
        incomingOwnerToken: "",
        storage,
        onCleanupRequired: onCleanup,
      }),
    ).toEqual({ status: "blocked_invalid_token" });
    expect(
      await checkLaunchOwnerFence({
        incomingOwnerToken: "@alice:atum.example",
        storage,
        onCleanupRequired: onCleanup,
      }),
    ).toEqual({ status: "blocked_invalid_token" });
    expect(storage.readCurrent()).toBeNull();

    // First bind persists opaque token
    expect(
      await checkLaunchOwnerFence({
        incomingOwnerToken: "opaque-owner-token-A",
        storage,
        onCleanupRequired: onCleanup,
      }),
    ).toEqual({ status: "allowed", firstBind: true });
    expect(storage.readCurrent()).toBe("opaque-owner-token-A");

    // Matching token on relaunch
    expect(
      await checkLaunchOwnerFence({
        incomingOwnerToken: "opaque-owner-token-A",
        storage,
        onCleanupRequired: onCleanup,
      }),
    ).toEqual({ status: "allowed", firstBind: false });
    expect(onCleanup).not.toHaveBeenCalled();

    // Mismatched token blocks startup and triggers native cleanup request
    expect(
      await checkLaunchOwnerFence({
        incomingOwnerToken: "opaque-owner-token-B",
        storage,
        onCleanupRequired: onCleanup,
      }),
    ).toEqual({ status: "blocked_owner_mismatch" });
    expect(onCleanup).toHaveBeenCalledWith("owner_mismatch");
  });

  it("does not bind a late owner read after retirement", async () => {
    const storage = createMemoryOwnerStorage();
    let current = true;
    const fence = checkLaunchOwnerFence({
      incomingOwnerToken: "owner",
      storage,
      isCurrent: () => current,
    });
    current = false;
    expect((await fence).status).not.toBe("allowed");
    expect(storage.readCurrent()).toBeNull();
  });

  it("stops app services before the registry and closes storage even when a disposer throws", async () => {
    const calls: string[] = [];
    setAtumGraftMode(true);
    try {
      disposeOnFoundationReplace(undefined, async () => {
        calls.push("storage");
      });
      disposeOnFoundationReplace(undefined, () => {
        calls.push("registry");
      });
      disposeOnFoundationReplace(undefined, () => {
        calls.push("services");
        throw new Error("test");
      });
      await expect(disposeGraftFoundation()).rejects.toThrow("Incomplete graft teardown");
      await disposeGraftFoundation();
      expect(calls).toEqual(["services", "registry", "storage"]);
    } finally {
      setAtumGraftMode(false);
    }
  });
});
