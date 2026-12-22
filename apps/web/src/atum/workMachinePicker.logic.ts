import type { EnvironmentId, EnvironmentMachineKind } from "@t3tools/contracts";

import type { EnvironmentOption } from "../components/BranchToolbar.logic";
import {
  peerDisplayStatus,
  peerEnvironmentIdFor,
  type PeerEnvironment,
  type PeerEnvironmentStatus,
  type PeerLiveness,
} from "./peerEnvironments.logic";

/** `connecting` has not joined the catalog yet; `reconnecting` has, and lost its connection. */
export type WorkMachineRowStatus =
  | "available"
  | "reconnecting"
  | Exclude<PeerEnvironmentStatus, "ready">;

export interface WorkMachineRow {
  readonly key: string;
  /** Null for a peer Mac that has not joined the catalog yet. */
  readonly environmentId: EnvironmentId | null;
  /** Null means "This Mac": the picker shows the localized name. */
  readonly label: string | null;
  readonly machine: EnvironmentMachineKind;
  readonly status: WorkMachineRowStatus;
  /** Null for This Mac and for environments that are not one of the owner's Macs. */
  readonly liveness: PeerLiveness | null;
  /** Null when the Mac is not in the owner's saved order, or the order is not known. */
  readonly priorityRank: number | null;
  readonly selectable: boolean;
  readonly active: boolean;
}

export interface WorkMachinePickerModel {
  readonly visible: boolean;
  readonly locked: boolean;
  readonly active: WorkMachineRow | null;
  readonly rows: ReadonlyArray<WorkMachineRow>;
  /** No other Mac signed in yet: the menu explains how to add one. */
  readonly showSignInHint: boolean;
}

/** Ranked Macs in the owner's order, then the rest as they were, usable ones first. */
function orderRows(rows: ReadonlyArray<WorkMachineRow>): ReadonlyArray<WorkMachineRow> {
  return rows.toSorted(
    (a, b) =>
      (a.priorityRank ?? Number.MAX_SAFE_INTEGER) - (b.priorityRank ?? Number.MAX_SAFE_INTEGER) ||
      (a.priorityRank === null
        ? Number(b.status === "available") - Number(a.status === "available")
        : 0),
  );
}

/**
 * Machines this thread can run on (the project's environments) and the owner's other Macs that
 * cannot take it right now, with why. A single Mac with no peers shows nothing at all.
 */
export function buildWorkMachinePickerModel(input: {
  readonly environments: ReadonlyArray<EnvironmentOption>;
  readonly activeEnvironmentId: EnvironmentId | null;
  readonly canChangeEnvironment: boolean;
  readonly peers: ReadonlyArray<PeerEnvironment>;
  readonly connectedEnvironmentIds: ReadonlySet<string>;
  readonly pairedEnvironmentIdByPeer: ReadonlyMap<string, string>;
  readonly localPriorityRank: number | null;
}): WorkMachinePickerModel {
  const locked = !input.canChangeEnvironment;
  const listed = new Set<string>(input.environments.map((env) => env.environmentId));
  const peersByEnvironment = new Map(
    input.peers.map((peer) => [peerEnvironmentIdFor(peer, input.pairedEnvironmentIdByPeer), peer]),
  );
  const environmentRows = input.environments
    .toSorted((a, b) => Number(b.isPrimary) - Number(a.isPrimary))
    .map((env): WorkMachineRow => {
      const active = env.environmentId === input.activeEnvironmentId;
      const peer = peersByEnvironment.get(env.environmentId);
      const peerStatus = peer
        ? peerDisplayStatus(peer, input.connectedEnvironmentIds, input.pairedEnvironmentIdByPeer)
        : "available";
      const status = peerStatus === "connecting" ? "reconnecting" : peerStatus;
      return {
        key: `env:${env.environmentId}`,
        environmentId: env.environmentId,
        label: env.isPrimary ? null : env.label,
        machine: env.machine,
        status,
        liveness: peer?.liveness ?? null,
        priorityRank: env.isPrimary ? input.localPriorityRank : (peer?.priorityRank ?? null),
        selectable: status === "available" && (!locked || active),
        active,
      };
    });
  const peerRows = input.peers.flatMap((peer): ReadonlyArray<WorkMachineRow> => {
    const environmentId = peerEnvironmentIdFor(peer, input.pairedEnvironmentIdByPeer);
    if (environmentId !== null && listed.has(environmentId)) return [];
    const status = peerDisplayStatus(
      peer,
      input.connectedEnvironmentIds,
      input.pairedEnvironmentIdByPeer,
    );
    // Connected but without this project: it cannot run this thread, and it is not unwell.
    if (status === "available") return [];
    return [
      {
        key: `peer:${peer.id}`,
        environmentId: null,
        label: peer.label,
        machine: peer.machine,
        status,
        liveness: peer.liveness,
        priorityRank: peer.priorityRank,
        selectable: false,
        active: false,
      },
    ];
  });
  const active = environmentRows.find((row) => row.active) ?? null;
  return {
    visible: input.peers.length > 0 || input.environments.length > 1,
    locked,
    active,
    rows: orderRows([...environmentRows, ...peerRows]),
    showSignInHint: input.peers.length === 0,
  };
}
