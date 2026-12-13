/**
 * Work version history client: the list/restore transport over Work's existing history RPCs,
 * per-file notice state (drawer open, replacement banner, our own pending writes) and the
 * registry the restore flow uses to reload an open editor onto the restored bytes.
 */
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  createEnvironmentRpcCommand,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  WS_METHODS,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadId,
  type WorkFileHistoryEntry,
  type WorkHeldPathReconciliationOutcome,
} from "@t3tools/contracts";
import { createContext, useContext } from "react";
import { create } from "zustand";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";

export interface WorkHistoryTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly cwd: string;
  readonly relativePath: string;
}

export interface WorkHistoryListing {
  readonly entries: ReadonlyArray<WorkFileHistoryEntry>;
  /** Hash of the file as it is now; the base a restore writes against. */
  readonly currentSha256: string | null;
  readonly held: {
    readonly requestId: string;
    readonly reconciliationOutcome: WorkHeldPathReconciliationOutcome;
  } | null;
}

export type WorkHistoryRestoreOutcome =
  | { readonly status: "restored"; readonly resultSha256: string }
  /** The file moved since it was listed: nothing was written. */
  | { readonly status: "stale" }
  | { readonly status: "failed" };

export interface WorkHistoryTransport {
  /** Rejects when the history cannot be read. */
  readonly list: (
    target: WorkHistoryTarget & { readonly holdOnly?: boolean },
  ) => Promise<WorkHistoryListing>;
  readonly restore: (
    target: WorkHistoryTarget & {
      readonly entryId: string;
      readonly baseSha256: string;
      readonly requestId: string;
    },
  ) => Promise<WorkHistoryRestoreOutcome>;
}

const makeCommands = () => ({
  list: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:work:history-list",
    tag: WS_METHODS.workFilesListHistory,
  }),
  restore: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:work:history-restore",
    tag: WS_METHODS.workFilesRestoreHistory,
  }),
});
let commands: ReturnType<typeof makeCommands> | undefined;
const quiet = { reportFailure: false, reportDefect: false } as const;

export const liveWorkHistoryTransport: WorkHistoryTransport = {
  list: async ({ environmentId, ...input }) => {
    commands ??= makeCommands();
    const result = await runAtomCommand(
      appAtomRegistry,
      commands.list,
      { environmentId, input },
      quiet,
    );
    if (result._tag !== "Success") throw new Error("Version history is unavailable.");
    return {
      entries: result.value.entries,
      currentSha256: result.value.currentSha256 ?? null,
      held: result.value.held ?? null,
    };
  },
  restore: async ({ environmentId, ...input }) => {
    commands ??= makeCommands();
    const result = await runAtomCommand(
      appAtomRegistry,
      commands.restore,
      { environmentId, input },
      quiet,
    ).catch(() => null);
    if (result === null || isAtomCommandInterrupted(result)) return { status: "failed" };
    if (result._tag === "Success") {
      if (
        result.value.alreadyCommitted &&
        result.value.currentSha256 !== result.value.resultSha256
      ) {
        return { status: "stale" };
      }
      return { status: "restored", resultSha256: result.value.resultSha256 };
    }
    const failure = squashAtomCommandFailure(result) as { readonly code?: unknown };
    return failure?.code === "stale_base" ? { status: "stale" } : { status: "failed" };
  },
};

export const WorkHistoryTransportContext =
  createContext<WorkHistoryTransport>(liveWorkHistoryTransport);

export function useWorkHistoryTransport(): WorkHistoryTransport {
  return useContext(WorkHistoryTransportContext);
}

export function workFileNoticeKey(ref: ScopedThreadRef, relativePath: string): string {
  return `${scopedThreadKey(ref)}\u0000${relativePath}`;
}

interface WorkFileNoticeEntry {
  readonly historyOpen: boolean;
  /** Set by an open editor that reloaded bytes someone else wrote over `previousSha256`. */
  readonly reloaded: { readonly nonce: number; readonly previousSha256: string } | null;
  readonly replaced: {
    readonly kind: "assistant" | "disk";
    readonly previousSha256: string | null;
    readonly currentSha256: string | null;
  } | null;
  /** The hash our own restore or "Keep mine" will leave on disk; that change is not a replacement. */
  readonly ownWriteSha256: string | null;
}

const EMPTY_ENTRY: WorkFileNoticeEntry = {
  historyOpen: false,
  reloaded: null,
  replaced: null,
  ownWriteSha256: null,
};

interface WorkFileNoticeStore {
  readonly byFileKey: Readonly<Record<string, WorkFileNoticeEntry>>;
  readonly patch: (key: string, patch: Partial<WorkFileNoticeEntry>) => void;
}

export const useWorkFileNoticeStore = create<WorkFileNoticeStore>((set) => ({
  byFileKey: {},
  patch: (key, patch) =>
    set((state) => ({
      byFileKey: {
        ...state.byFileKey,
        [key]: { ...(state.byFileKey[key] ?? EMPTY_ENTRY), ...patch },
      },
    })),
}));

export function selectWorkFileNotice(
  byFileKey: Readonly<Record<string, WorkFileNoticeEntry>>,
  key: string,
): WorkFileNoticeEntry {
  return byFileKey[key] ?? EMPTY_ENTRY;
}

function readEntry(key: string): WorkFileNoticeEntry {
  return selectWorkFileNotice(useWorkFileNoticeStore.getState().byFileKey, key);
}

export function openWorkVersionHistory(ref: ScopedThreadRef, relativePath: string): void {
  useWorkFileNoticeStore.getState().patch(workFileNoticeKey(ref, relativePath), {
    historyOpen: true,
  });
}

export function closeWorkVersionHistory(ref: ScopedThreadRef, relativePath: string): void {
  useWorkFileNoticeStore.getState().patch(workFileNoticeKey(ref, relativePath), {
    historyOpen: false,
  });
}

export function expectOwnWorkWrite(
  ref: ScopedThreadRef,
  relativePath: string,
  sha256: string | null,
): void {
  useWorkFileNoticeStore.getState().patch(workFileNoticeKey(ref, relativePath), {
    ownWriteSha256: sha256,
  });
}

/** True (and forgotten) when `sha256` is the result of our own pending restore or save. */
export function consumeOwnWorkWrite(
  ref: ScopedThreadRef,
  relativePath: string,
  sha256: string | null,
): boolean {
  const key = workFileNoticeKey(ref, relativePath);
  const expected = readEntry(key).ownWriteSha256;
  if (expected === null || expected !== sha256) return false;
  useWorkFileNoticeStore.getState().patch(key, { ownWriteSha256: null });
  return true;
}

/**
 * An open editor reloaded bytes it did not write. Restores and "Keep mine" leave the hash they
 * expect, so only somebody else's write raises the banner.
 */
export function reportWorkEditorReloaded(
  ref: ScopedThreadRef,
  relativePath: string,
  event: { readonly sha256: string; readonly previousSha256: string },
): void {
  if (consumeOwnWorkWrite(ref, relativePath, event.sha256)) return;
  const key = workFileNoticeKey(ref, relativePath);
  useWorkFileNoticeStore.getState().patch(key, {
    reloaded: {
      nonce: (readEntry(key).reloaded?.nonce ?? 0) + 1,
      previousSha256: event.previousSha256,
    },
  });
}

export function setWorkFileReplaced(
  ref: ScopedThreadRef,
  relativePath: string,
  replaced: WorkFileNoticeEntry["replaced"],
): void {
  useWorkFileNoticeStore
    .getState()
    .patch(workFileNoticeKey(ref, relativePath), { replaced, reloaded: null });
}

/** What the restore flow needs from an open editor of the file. */
export interface WorkEditorReloadHandle {
  readonly dirty: boolean;
  readonly editorVersion: number;
  readonly reloadFromDisk: (version?: number) => Promise<void>;
  readonly diskChanged: () => Promise<void>;
}

const editorHandles = new Map<string, WorkEditorReloadHandle>();

export function registerWorkEditorReload(
  ref: ScopedThreadRef,
  relativePath: string,
  handle: WorkEditorReloadHandle,
): () => void {
  const key = workFileNoticeKey(ref, relativePath);
  editorHandles.set(key, handle);
  return () => {
    if (editorHandles.get(key) === handle) editorHandles.delete(key);
  };
}

export function getWorkEditorReload(
  ref: ScopedThreadRef,
  relativePath: string,
): WorkEditorReloadHandle | undefined {
  return editorHandles.get(workFileNoticeKey(ref, relativePath));
}

const newRequestId = (): string =>
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? // @effect-diagnostics-next-line cryptoRandomUUID:off -- Browser restore request id outside an Effect runtime.
      crypto.randomUUID()
    : `restore-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

/**
 * Restores one history entry as a `restore` write against the hash the listing showed. A retry
 * of an attempt whose answer was lost reuses its request id, so it is applied at most once.
 * On success, an open editor reloads the restored bytes.
 */
export async function restoreWorkHistoryEntry(input: {
  readonly transport: WorkHistoryTransport;
  readonly target: WorkHistoryTarget;
  readonly threadRef: ScopedThreadRef;
  readonly entry: WorkFileHistoryEntry;
  readonly baseSha256: string;
  readonly retryOf?: { readonly entryId: string; readonly requestId: string } | null;
}): Promise<WorkHistoryRestoreOutcome & { readonly requestId: string }> {
  const requestId =
    input.retryOf?.entryId === input.entry.entryId ? input.retryOf.requestId : newRequestId();
  const editor = getWorkEditorReload(input.threadRef, input.target.relativePath);
  const version = editor?.editorVersion;
  expectOwnWorkWrite(input.threadRef, input.target.relativePath, input.entry.sha256);
  const outcome = await input.transport
    .restore({
      ...input.target,
      entryId: input.entry.entryId,
      baseSha256: input.baseSha256,
      requestId,
    })
    .catch(() => ({ status: "failed" as const }));
  if (outcome.status !== "restored") {
    expectOwnWorkWrite(input.threadRef, input.target.relativePath, null);
    return { ...outcome, requestId };
  }
  setWorkFileReplaced(input.threadRef, input.target.relativePath, null);
  const current = getWorkEditorReload(input.threadRef, input.target.relativePath);
  if (current !== undefined) {
    // A retry or newly mounted editor may contain edits made after the original choice.
    await (
      current === editor && !input.retryOf ? current.reloadFromDisk(version) : current.diskChanged()
    ).catch(() => undefined);
    expectOwnWorkWrite(input.threadRef, input.target.relativePath, null);
  }
  return { ...outcome, requestId };
}
