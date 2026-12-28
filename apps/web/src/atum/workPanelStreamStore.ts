import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { createEnvironmentSubscriptionAtomFamily } from "@t3tools/client-runtime/state/runtime";
import type {
  ScopedThreadRef,
  ThreadWorkspaceState,
  WorkPanelOpenRequest,
  WorkPanelRenamedEvent,
  WorkPanelStreamEvent,
  WorkPanelSubscribeInput,
} from "@t3tools/contracts";
import { WORK_WS_METHODS } from "@t3tools/shared/workRpc";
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

interface DurableWorkPanelState {
  readonly workPanelState?: ThreadWorkspaceState | undefined;
  readonly streamLive: boolean;
}

interface ThreadEntry {
  state: DurableWorkPanelState;
  readonly listeners: Set<(state: WorkPanelThreadStreamState) => void>;
  readonly unmount: () => void;
}

const entries = new Map<string, ThreadEntry>();

function notifyEntry(entry: ThreadEntry, payload: WorkPanelThreadStreamState) {
  for (const listener of entry.listeners) {
    listener(payload);
  }
}

function handleStreamEvent(key: string, event: WorkPanelStreamEvent) {
  const entry = entries.get(key);
  if (entry === undefined) return;
  if (event.kind === "synchronized") {
    if (!entry.state.streamLive) {
      entry.state = { ...entry.state, streamLive: true };
      notifyEntry(entry, entry.state);
    }
    return;
  }
  if (event.kind === "work-panel-state") {
    const nextWorkPanelState =
      entry.state.workPanelState !== undefined &&
      entry.state.workPanelState.revision > event.state.revision
        ? entry.state.workPanelState
        : event.state;
    entry.state = {
      workPanelState: nextWorkPanelState,
      streamLive: true,
    };
    notifyEntry(entry, entry.state);
    return;
  }
  if (event.kind === "work-panel-open") {
    if (!entry.state.streamLive) {
      entry.state = { ...entry.state, streamLive: true };
    }
    // Deliver one-shot open requests only to live listeners; never retain them on entry.state so
    // newly mounted listeners never replay stale historical open commands.
    notifyEntry(entry, {
      ...entry.state,
      latestWorkPanelOpenRequest: event.request,
    });
    return;
  }
  if (!entry.state.streamLive) {
    entry.state = { ...entry.state, streamLive: true };
  }
  notifyEntry(entry, {
    ...entry.state,
    latestWorkPanelRenamedEvent: event.event,
  });
}

function handleStreamClosed(key: string) {
  const entry = entries.get(key);
  if (entry === undefined || !entry.state.streamLive) return;
  entry.state = { ...entry.state, streamLive: false };
  notifyEntry(entry, entry.state);
}

const workPanelStreamAtomFamily = createEnvironmentSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:work:panel-stream",
  idleTtlMs: 0,
  subscribe: (input: WorkPanelSubscribeInput, environmentId) => {
    const key = scopedThreadKey({ environmentId, threadId: input.threadId });
    return subscribeWorkRpc(WORK_WS_METHODS.workPanelSubscribe, input).pipe(
      Stream.tap((event) =>
        Effect.sync(() => {
          handleStreamEvent(key, event);
        }),
      ),
      Stream.ensuring(
        Effect.sync(() => {
          handleStreamClosed(key);
        }),
      ),
    );
  },
});

function getOrCreateEntry(
  ref: ScopedThreadRef,
  listener: (state: WorkPanelThreadStreamState) => void,
): ThreadEntry {
  const key = scopedThreadKey(ref);
  const existing = entries.get(key);
  if (existing !== undefined) {
    existing.listeners.add(listener);
    return existing;
  }

  // Mount may synchronously deliver a command. Install its listener first.
  const listeners = new Set([listener]);
  const entry: ThreadEntry = {
    state: { streamLive: false },
    listeners,
    unmount: () => {},
  };
  entries.set(key, entry);

  const unmount = appAtomRegistry.mount(
    workPanelStreamAtomFamily({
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
  const entry = getOrCreateEntry(ref, listener);
  listener(entry.state);
  return () => {
    entry.listeners.delete(listener);
    if (entry.listeners.size === 0) {
      entries.delete(key);
      entry.unmount();
    }
  };
}
