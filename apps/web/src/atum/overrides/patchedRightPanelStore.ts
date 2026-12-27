import type { ScopedThreadRef } from "@t3tools/contracts";

import {
  hostRightPanel,
  migratePersistedRightPanelState as upstreamMigratePersistedRightPanelState,
  rightPanelHostRef,
  selectThreadRightPanelState as upstreamSelectThreadRightPanelState,
  useRightPanelStore as upstreamUseRightPanelStore,
  type RightPanelSurface as UpstreamRightPanelSurface,
  type ThreadPanelVisibility,
  type ThreadRightPanelState as UpstreamThreadRightPanelState,
} from "../../rightPanelStore";
import type { WorkFileRevealTarget } from "../workPanel";
import {
  isValidPersistedFileSurface,
  notifyRightPanelThreadRemoved,
  onRightPanelThreadRemoved,
  RIGHT_PANEL_STORAGE_KEY,
  RIGHT_PANEL_STORAGE_VERSION,
  stripWorkFileReveal,
} from "./rightPanelHooks";

export type AtumFileRightPanelSurface = Extract<UpstreamRightPanelSurface, { kind: "file" }> & {
  revealTarget?: WorkFileRevealTarget;
  refreshRevision?: number;
};

export type AtumRightPanelSurface =
  | Exclude<UpstreamRightPanelSurface, { kind: "file" }>
  | AtumFileRightPanelSurface;

export type AtumThreadRightPanelState = Omit<UpstreamThreadRightPanelState, "surfaces"> & {
  surfaces: ReadonlyArray<AtumRightPanelSurface>;
};

type UpstreamStoreState = ReturnType<typeof upstreamUseRightPanelStore.getState>;
type AtumRightPanelStoreState = Omit<UpstreamStoreState, "byThreadKey"> & {
  byThreadKey: Record<string, AtumThreadRightPanelState>;
};

type AtumRightPanelStoreHook = {
  (): AtumRightPanelStoreState;
  <T>(selector: (state: AtumRightPanelStoreState) => T): T;
  getState: () => AtumRightPanelStoreState;
  getInitialState: () => AtumRightPanelStoreState;
  setState: (
    partial:
      | AtumRightPanelStoreState
      | Partial<AtumRightPanelStoreState>
      | ((
          state: AtumRightPanelStoreState,
        ) => AtumRightPanelStoreState | Partial<AtumRightPanelStoreState>),
    replace?: boolean,
  ) => void;
  subscribe: typeof upstreamUseRightPanelStore.subscribe;
  persist: typeof upstreamUseRightPanelStore.persist;
};

export const useRightPanelStore = upstreamUseRightPanelStore as unknown as AtumRightPanelStoreHook;

export const migratePersistedRightPanelState =
  upstreamMigratePersistedRightPanelState as unknown as (persistedState: unknown) => {
    byThreadKey: Record<string, AtumThreadRightPanelState>;
    threadPanelVisibilityByThreadKey: Record<string, ThreadPanelVisibility>;
  };

export const selectThreadRightPanelState = upstreamSelectThreadRightPanelState as unknown as (
  byThreadKey: Record<string, AtumThreadRightPanelState>,
  ref: ScopedThreadRef | null | undefined,
) => AtumThreadRightPanelState;

export {
  hostRightPanel,
  isValidPersistedFileSurface,
  notifyRightPanelThreadRemoved,
  onRightPanelThreadRemoved,
  RIGHT_PANEL_STORAGE_KEY,
  RIGHT_PANEL_STORAGE_VERSION,
  rightPanelHostRef,
  stripWorkFileReveal,
  type ThreadPanelVisibility,
};
export type {
  AtumRightPanelSurface as RightPanelSurface,
  AtumThreadRightPanelState as ThreadRightPanelState,
};
