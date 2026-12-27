import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { createEnvironmentSubscriptionAtomFamily } from "@t3tools/client-runtime/state/runtime";
import {
  WS_METHODS,
  type ScopedThreadRef,
  type ThreadWorkspaceState,
  type WorkPanelOpenRequest,
  type WorkPanelRenamedEvent,
  type WorkPanelStreamEvent,
  type WorkPanelSubscribeInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { subscribeWorkRpc } from "./workRpcClient";

export interface WorkPanelThreadStreamState {
  readonly workPanelState?: ThreadWorkspaceState | undefined;
  readonly latestWorkPanelOpenRequest?: WorkPanelOpenRequest | undefined;
  readonly latestWorkPanelRenamedEvent?: WorkPanelRenamedEvent | undefined;
  readonly streamLive: boolean;
}

interface ThreadEntry {
  state: WorkPanelThreadStreamState;
  readonly listeners: Set<(state: WorkPanelThreadStreamState) => void>;
  readonly unmount: () => void;
}

const entries = new Map<string, ThreadEntry>();

function applyWorkPanelStreamEvent(
  current: WorkPanelThreadStreamState,
  event: WorkPanelStreamEvent,
): WorkPanelThreadStreamState {
  if (event.kind === "synchronized") {
    return current.streamLive ? current : { ...current, streamLive: true };
  }
  if (event.kind === "work-panel-open") {
    return {
      ...current,
      streamLive: true,
      latestWorkPanelOpenRequest: event.request,
    };
  }
  if (event.kind === "work-panel-state") {
    return {
      ...current,
      streamLive: true,
      workPanelState:
        current.workPanelState !== undefined &&
        current.workPanelState.revision > event.state.revision
          ? current.workPanelState
          : event.state,
    };
  }
  return {
    ...current,
    streamLive: true,
    latestWorkPanelRenamedEvent: event.event,
  };
}

function getOrCreateEntry(ref: ScopedThreadRef): ThreadEntry {
  const key = scopedThreadKey(ref);
  const existing = entries.get(key);
  if (existing !== undefined) return existing;

  const listeners = new Set<(state: WorkPanelThreadStreamState) => void>();
  const entry: ThreadEntry = {
    state: { streamLive: false },
    listeners,
    unmount: () => {},
  };

  const notify = () => {
    for (const listener of listeners) {
      listener(entry.state);
    }
  };

  const streamAtomFamily = createEnvironmentSubscriptionAtomFamily(connectionAtomRuntime, {
    label: `environment-data:work:panel-stream:${key}`,
    idleTtlMs: 0,
    subscribe: (input: WorkPanelSubscribeInput) =>
      subscribeWorkRpc(WS_METHODS.workPanelSubscribe, input).pipe(
        Stream.tap((event) =>
          Effect.sync(() => {
            entry.state = applyWorkPanelStreamEvent(entry.state, event);
            notify();
          }),
        ),
        Stream.ensuring(
          Effect.sync(() => {
            if (entry.state.streamLive) {
              entry.state = { ...entry.state, streamLive: false };
              notify();
            }
          }),
        ),
      ),
  });

  const unmount = appAtomRegistry.mount(
    streamAtomFamily({
      environmentId: ref.environmentId,
      input: { threadId: ref.threadId },
    }),
  );
  const nextEntry: ThreadEntry = {
    get state() {
      return entry.state;
    },
    set state(value) {
      entry.state = value;
    },
    listeners,
    unmount,
  };
  entries.set(key, nextEntry);
  return nextEntry;
}

/**
 * Subscribes to the dedicated `work.panel.subscribe` RPC stream for a thread, decoupling
 * Work panel state, open-file requests, and starter renames from upstream's thread stream.
 */
export function subscribeWorkPanelStream(
  ref: ScopedThreadRef,
  listener: (state: WorkPanelThreadStreamState) => void,
): () => void {
  const key = scopedThreadKey(ref);
  const entry = getOrCreateEntry(ref);
  entry.listeners.add(listener);
  listener(entry.state);
  return () => {
    entry.listeners.delete(listener);
    if (entry.listeners.size === 0) {
      entry.unmount();
      if (entries.get(key) === entry) {
        entries.delete(key);
      }
    }
  };
}
