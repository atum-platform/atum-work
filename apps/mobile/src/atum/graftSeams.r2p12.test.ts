/** R2-P1-2 negative tests for ThreadHandoffCard, linkedThread, and ConnectionEnvironmentRow seams. */

import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  ATUM_MOBILE_PEERS_CONTRACT,
  type AtumMobilePeersSnapshot,
  canAutoPairLinkedEnvironment,
  canEditEnvironmentUrl,
  canFollowHandoffEnvironment,
  canUseSavedPeer,
  isAtumGraftMode,
  setActiveAuthorizedPeersSnapshot,
  setAtumGraftMode,
} from "./peers.logic";

const MOBILE_SRC = NodePath.resolve(__dirname, "..");

const AUTHORIZED_SNAPSHOT: AtumMobilePeersSnapshot = {
  contract: ATUM_MOBILE_PEERS_CONTRACT,
  generation: 1,
  seq: 1,
  revision: "rev-1",
  observedAtMs: 1_000_000,
  peers: [
    {
      deviceServiceId: "dev-mac-1",
      displayName: "Authorized Studio Mac",
      livenessState: "online",
      reachable: true,
      status: "ready",
      reconnectRequired: false,
      environmentId: "env-mac-1",
      httpBaseUrl: "https://mac1.relay.atumplatform.com",
      wsBaseUrl: "wss://mac1.relay.atumplatform.com",
      enrollmentEpoch: 1,
      routeEpoch: 10,
      routeExpiresAtMs: null,
    },
  ],
};

describe("R2-P1-2 graft seams: ThreadHandoffCard, linkedThread, and ConnectionEnvironmentRow", () => {
  afterEach(() => {
    setAtumGraftMode(false);
    setActiveAuthorizedPeersSnapshot(null);
  });

  it("preserves standalone T3 behavior by default (isAtumGraftMode() === false)", () => {
    expect(isAtumGraftMode()).toBe(false);
    expect(canAutoPairLinkedEnvironment()).toBe(true);
    expect(canFollowHandoffEnvironment("env-any-machine", true)).toBe(true);
    expect(canFollowHandoffEnvironment("env-any-machine", false)).toBe(false);
    expect(canEditEnvironmentUrl(false)).toBe(true);
    expect(canEditEnvironmentUrl(true)).toBe(false);
  });

  it("blocks automatic linked-environment pairing and unauthorized handoff navigation in graft mode", () => {
    setAtumGraftMode(true);
    setActiveAuthorizedPeersSnapshot(AUTHORIZED_SNAPSHOT);

    // Automatic linked-environment pairing is completely disabled in graft mode.
    expect(canAutoPairLinkedEnvironment()).toBe(false);

    // Unauthorized handoff target is rejected even if marked reachable.
    expect(canFollowHandoffEnvironment("env-rogue", true)).toBe(false);
    expect(canFollowHandoffEnvironment("env-mac-1", false)).toBe(false);

    // Only peers present in the current atum.work.peers/1 snapshot may be followed when reachable.
    expect(canFollowHandoffEnvironment("env-mac-1", true)).toBe(true);

    expect(canUseSavedPeer("env-mac-1", "https://other.relay.atumplatform.com")).toBe(false);
    expect(canUseSavedPeer("env-mac-1", "https://mac1.relay.atumplatform.com")).toBe(true);

    // Clearing the snapshot revokes handoff navigation to every target.
    setActiveAuthorizedPeersSnapshot(null);
    expect(canFollowHandoffEnvironment("env-mac-1", true)).toBe(false);
  });

  it("blocks direct environment URL editing for all rows in graft mode", () => {
    setAtumGraftMode(true);
    expect(canEditEnvironmentUrl(false)).toBe(false);
    expect(canEditEnvironmentUrl(true)).toBe(false);
  });

  it("wires R2-P1-2 guards into linkedThread.ts, ThreadHandoffCard.tsx, and ConnectionEnvironmentRow.tsx", () => {
    const linkedThreadSrc = NodeFS.readFileSync(
      NodePath.join(MOBILE_SRC, "state/linkedThread.ts"),
      "utf8",
    );
    expect(linkedThreadSrc).toContain("canAutoPairLinkedEnvironment");
    expect(linkedThreadSrc).toMatch(/if\s*\(\s*!canAutoPairLinkedEnvironment\(\)\s*\)/u);

    const handoffCardSrc = NodeFS.readFileSync(
      NodePath.join(MOBILE_SRC, "features/threads/ThreadHandoffCard.tsx"),
      "utf8",
    );
    expect(handoffCardSrc).toContain("!canFollowHandoffEnvironment(handoff.environmentId, true)");
    expect(handoffCardSrc).toContain(
      "!canFollowHandoffEnvironment(moved.environmentId, reachable)",
    );
    expect(handoffCardSrc).toContain("canAutoPairLinkedEnvironment");
    expect(handoffCardSrc).toMatch(/if\s*\(\s*!canAutoPairLinkedEnvironment\(\)\s*\)\s*return;/u);

    const envRowSrc = NodeFS.readFileSync(
      NodePath.join(MOBILE_SRC, "features/connection/ConnectionEnvironmentRow.tsx"),
      "utf8",
    );
    expect(envRowSrc).toContain("canEditEnvironmentUrl");
    expect(envRowSrc).toMatch(/canEditEnvironmentUrl\(props\.environment\.isRelayManaged\)/u);
    expect(envRowSrc).toMatch(/if\s*\(\s*urlEditingDisabled\s*\)\s*return;/u);
  });
});
