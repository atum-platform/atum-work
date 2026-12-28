/**
 * Pure mapping from the account's Macs (`atum.work.peers/1` + the peer engine's per-Mac state) to
 * the calm, locked copy of the Atum Macs screen (P1-E state matrix rows 1-12). No ad-hoc strings:
 * every title, body, badge and action label comes from `ATUM_MOBILE_GRAFT_EN_COPY`. Raw device
 * ids, environment ids and tunnel hosts never reach a label.
 */
import { ATUM_MOBILE_GRAFT_EN_COPY as copy } from "./copy";
import type { AtumPeerRuntimeState } from "./peerEnvironments";
import { macDisplayName } from "./peerPresentation";
import type { AtumMobilePeer, AtumMobilePeersSnapshot } from "./peers.logic";

export type AtumMacRowKind =
  | "online"
  | "reconnecting"
  | "asleep"
  | "offline"
  | "needs_update"
  | "restricted"
  | "unreachable"
  | "unavailable"
  | "signed_out"
  | "verify_failed"
  | "clock_skew"
  | "feature_unavailable";

/** `reconnect` asks native for a user-tapped exchange; the others never mint a credential. */
export type AtumMacAction = "reconnect" | "try_again" | "refresh";

export interface AtumMacRow {
  readonly deviceServiceId: string;
  readonly environmentId: string | null;
  readonly displayName: string;
  readonly kind: AtumMacRowKind;
  readonly badge: string;
  readonly title: string | null;
  readonly body: string | null;
  readonly diagnostic: string | null;
  readonly action: AtumMacAction | null;
  readonly actionLabel: string | null;
}

export interface AtumMacsScreenModel {
  /** A screen-wide notice (no Macs, or this iPhone is offline), shown above any rows. */
  readonly notice: {
    readonly title: string;
    readonly body: string;
    readonly action: "refresh" | "try_again";
    readonly actionLabel: string;
  } | null;
  readonly sectionTitle: string;
  readonly rows: ReadonlyArray<AtumMacRow>;
  readonly refreshLabel: string;
}

// Only opaque support references reach the locked "Code" placeholder.
const DIAGNOSTICS = new Map([
  ["dpop_required", "01"],
  ["device_key_unavailable", "02"],
  ["dpop_unknown", "03"],
  ["dpop_key_mismatch", "04"],
  ["dpop_token_mismatch", "05"],
  ["dpop_invalid_proof", "06"],
  ["dpop_replay", "07"],
  ["dpop_request_mismatch", "08"],
]);

const ACTION_LABELS: Record<AtumMacAction, string> = {
  reconnect: copy.reconnect,
  try_again: copy.tryAgain,
  refresh: copy.refresh,
};

/** The display name is presentation only; an empty one falls back to a generic, locked word. */
function nameOf(peer: AtumMobilePeer): string {
  return macDisplayName(peer.displayName, peer.environmentId, peer.deviceServiceId);
}

function row(
  peer: AtumMobilePeer,
  kind: AtumMacRowKind,
  badge: string,
  title: string | null,
  body: string | null,
  action: AtumMacAction | null,
  diagnostic: string | null = null,
): AtumMacRow {
  return {
    deviceServiceId: peer.deviceServiceId,
    environmentId: peer.environmentId,
    displayName: nameOf(peer),
    kind,
    badge,
    title,
    body,
    diagnostic,
    action,
    actionLabel: action === null ? null : ACTION_LABELS[action],
  };
}

export function presentAtumMacRow(
  peer: AtumMobilePeer,
  state: AtumPeerRuntimeState | undefined,
): AtumMacRow {
  const name = nameOf(peer);
  const userState = state?.userState ?? "normal";
  if (
    peer.reconnectRequired ||
    state?.reconnectRequired === true ||
    userState === "revoked_reconnect_required"
  )
    return row(
      peer,
      "signed_out",
      copy.unavailable,
      copy.signedOutTitle(name),
      copy.signedOutBody,
      "reconnect",
    );
  if (
    userState === "verification_failed" ||
    userState === "dpop_required" ||
    userState === "device_key_unavailable"
  ) {
    const code = DIAGNOSTICS.get(state?.diagnosticCode ?? userState) ?? null;
    return row(
      peer,
      "verify_failed",
      copy.unavailable,
      copy.verifyFailedTitle(name),
      copy.verifyFailedBody,
      "reconnect",
      code === null ? null : copy.diagnosticCode(code),
    );
  }
  if (userState === "clock_skew")
    return row(
      peer,
      "clock_skew",
      copy.unavailable,
      copy.clockSkewTitle,
      copy.clockSkewBody,
      "try_again",
    );
  if (userState === "permission_denied")
    return row(
      peer,
      "feature_unavailable",
      copy.unavailable,
      copy.featureUnavailableTitle,
      copy.featureUnavailableBody,
      null,
    );
  if (userState === "restricted" || peer.status === "restricted")
    return row(
      peer,
      "restricted",
      copy.restricted,
      copy.macRestrictedTitle(name),
      copy.macRestrictedBody,
      null,
    );
  if (userState === "needs_update" || peer.status === "needs_update")
    return row(
      peer,
      "needs_update",
      copy.updateNeeded,
      copy.macNeedsUpdateTitle(name),
      copy.macNeedsUpdateBody,
      "refresh",
    );
  if (peer.status === "sleeping" || peer.livenessState === "sleeping")
    return row(
      peer,
      "asleep",
      copy.asleep,
      copy.macAsleepTitle(name),
      copy.macAsleepBody,
      "refresh",
    );
  if (peer.status === "offline" || peer.livenessState === "offline")
    return row(
      peer,
      "offline",
      copy.offline,
      copy.macOfflineTitle(name),
      copy.macOfflineBody,
      "refresh",
    );
  if (userState === "unreachable")
    return row(
      peer,
      "unreachable",
      copy.unavailable,
      copy.macUnreachableTitle(name),
      copy.macUnreachableBody,
      "try_again",
    );
  if (peer.status === "connecting")
    return row(peer, "reconnecting", copy.reconnecting, null, null, null);
  if (peer.status === "unavailable" || !peer.reachable)
    return row(peer, "unavailable", copy.unavailable, null, null, "refresh");
  return row(peer, "online", copy.online, null, null, null);
}

export function presentAtumMacsScreen(input: {
  readonly snapshot: AtumMobilePeersSnapshot;
  readonly peerStates: ReadonlyMap<string, AtumPeerRuntimeState>;
  readonly phoneOffline?: boolean;
  readonly readFailed?: boolean;
}): AtumMacsScreenModel {
  const rows = input.snapshot.peers.map((peer) =>
    presentAtumMacRow(peer, input.peerStates.get(peer.deviceServiceId)),
  );
  const notice =
    input.phoneOffline === true
      ? {
          title: copy.phoneOfflineTitle,
          body: copy.phoneOfflineBody,
          action: "try_again" as const,
          actionLabel: copy.tryAgain,
        }
      : rows.length === 0
        ? {
            title: input.readFailed ? copy.genericTitle : copy.noMacTitle,
            body: input.readFailed ? copy.genericBody : copy.noMacBody,
            action: "refresh" as const,
            actionLabel: copy.refresh,
          }
        : null;
  return { notice, sectionTitle: copy.yourMacs, rows, refreshLabel: copy.refresh };
}
