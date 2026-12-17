import type { EnvironmentId, EnvironmentMachineKind } from "@t3tools/contracts";

import type { EnvironmentOption } from "../components/BranchToolbar.logic";
import {
  peerDisplayStatus,
  peerEnvironmentIdFor,
  type PeerEnvironment,
} from "./peerEnvironments.logic";

export type WorkMachineRowStatus =
  | "available"
  | "connecting"
  | "sleeping"
  | "offline"
  | "needs_update";

export interface WorkMachineRow {
  readonly key: string;
  /** Null for a peer Mac that has not joined the catalog yet. */
  readonly environmentId: EnvironmentId | null;
  /** Null means "This Mac": the picker shows the localized name. */
  readonly label: string | null;
  readonly machine: EnvironmentMachineKind;
  readonly status: WorkMachineRowStatus;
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

/**
 * Machines this thread can run on (the project's environments), then the owner's other Macs that
 * cannot take it right now, with why. A single Mac with no peers shows nothing at all.
 */
export function buildWorkMachinePickerModel(input: {
  readonly environments: ReadonlyArray<EnvironmentOption>;
  readonly activeEnvironmentId: EnvironmentId | null;
  readonly canChangeEnvironment: boolean;
  readonly peers: ReadonlyArray<PeerEnvironment>;
  readonly connectedEnvironmentIds: ReadonlySet<string>;
  readonly pairedEnvironmentIdByPeer: ReadonlyMap<string, string>;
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
      const status = peer
        ? peerDisplayStatus(peer, input.connectedEnvironmentIds, input.pairedEnvironmentIdByPeer)
        : "available";
      return {
        key: `env:${env.environmentId}`,
        environmentId: env.environmentId,
        label: env.isPrimary ? null : env.label,
        machine: env.machine,
        status,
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
    rows: [...environmentRows, ...peerRows],
    showSignInHint: input.peers.length === 0,
  };
}
