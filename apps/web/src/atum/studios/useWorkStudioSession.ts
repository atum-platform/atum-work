/**
 * Shared session, file-sync, conflict-resolution, reload-serialization, and close-flush
 * lifecycle hook for Work's BetterOffice studios (Docs, Sheets, Slides).
 */
import type { WorkPanelBrokerLiveEditRequest } from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Root } from "react-dom/client";

import { useAssetUrlRefresh } from "~/assets/assetUrls";
import {
  ArtifactFileSync,
  bytesToBase64,
  sha256Hex,
  type ArtifactFileSyncState,
  type ArtifactWriteOutcome,
  type ArtifactWriteRequest,
} from "~/components/files/artifactFileSync";
import { OFFICE_PREVIEW_MAX_BYTES } from "~/components/files/officePreviewProtocol";
import { projectEnvironment } from "~/state/projects";
import { useAtomCommand } from "~/state/use-atom-command";

import { getWorkEditorMountKey, queueWorkUserEdits, useWorkFileViewStore } from "../workPanel";
import { attachWorkEditor } from "../workPanelTransport";
import {
  registerWorkEditorReload,
  reportWorkEditorReloaded,
  useWorkHistoryTransport,
} from "../workVersionHistory";
import { displayFileName, replacementKind } from "../workVersionHistory.logic";
import type {
  StudioSaveStatusValue,
  WorkOfficeStudioBaseProps,
  WorkOfficeStudioKind,
} from "./WorkOfficeStudioShell";

const LIVE_UNDO_HINT_MS = 6_000;

export type WorkStudioQueuedJournalEntry = Parameters<typeof queueWorkUserEdits>[1][number];
type WorkEditorLiveEditHandler = NonNullable<Parameters<typeof attachWorkEditor>[2]["liveEdit"]>;

export interface WorkStudioDraft<TJournalEntry = WorkStudioQueuedJournalEntry> {
  readonly bytes: Uint8Array;
  readonly sha256: string;
  readonly liveRequestIds: ReadonlyArray<string>;
  readonly journal: ReadonlyArray<TJournalEntry>;
}

// Switching tabs detaches the DOM before an async worker can finish saving. Keep just the
// native editor alive for that flush. A fast reopen waits for it, including conflict recovery.
const closingFiles = new Map<string, Promise<WorkStudioDraft<unknown> | null>>();

function isStaleWrite(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "failure" in error &&
    (error as { readonly failure?: unknown }).failure === "stale_file"
  );
}

async function withCleanup<T>(
  run: () => Promise<T>,
  cleanup: () => void | Promise<void>,
): Promise<T> {
  try {
    return await run();
  } finally {
    await cleanup();
  }
}

function studioEditor(
  sync: ArtifactFileSync,
  handlers: Pick<
    Parameters<typeof attachWorkEditor>[2],
    "flush" | "liveEdit" | "lookupLiveRequest"
  >,
) {
  return {
    get dirty() {
      return sync.dirty;
    },
    get editorInstanceId() {
      return sync.editorInstanceId;
    },
    get editorVersion() {
      return sync.editorVersion;
    },
    ...handlers,
  };
}

export type WorkStudioInitialState<TJournalEntry> =
  | { readonly status: "loading" }
  | {
      readonly status: "ready";
      readonly bytes: Uint8Array;
      readonly sha256: string;
      readonly draft?: WorkStudioDraft<TJournalEntry>;
    }
  | { readonly status: "failed" };

export type WorkStudioReloadMode =
  | {
      /** In-place async reload (Docs: `loadDocumentBuffer`). Strictly serialized to prevent overlapping restores. */
      readonly kind: "async";
      readonly canReload: () => boolean;
      readonly apply: (bytes: Uint8Array) => Promise<void>;
      readonly onBeforeStart?: () => void;
    }
  | {
      /** Prop-driven engine reopen (Sheets/Slides: `setWorkbook`/`setDeck`). Queues latest bytes if a reload is already in flight. */
      readonly kind: "prop";
      readonly onBeforeStart: () => void;
      readonly onApplyBytes: (bytes: Uint8Array) => void;
    };

export interface WorkStudioHandlers<TEditor, TJournalEntry> {
  readonly onInitialLoaded?: (input: {
    readonly bytes: Uint8Array;
    readonly sha256: string;
    readonly draft: WorkStudioDraft<TJournalEntry> | null;
    readonly isCancelled: () => boolean;
  }) => void;
  readonly serialize: () => Promise<Uint8Array | null>;
  readonly serializeForConflict?: () => Promise<Uint8Array | null>;
  readonly beforeWrite?: () => unknown;
  readonly afterWrite?: (outcome: ArtifactWriteOutcome, token: unknown) => void;
  readonly reloadMode: WorkStudioReloadMode;
  readonly liveEdit: WorkEditorLiveEditHandler;
  readonly flushFromBroker?: (sync: ArtifactFileSync) => ReturnType<ArtifactFileSync["flush"]>;
  readonly waitBeforeCloseFlush?: (editor: TEditor) => Promise<void>;
  readonly buildCloseDraft: (
    editor: TEditor,
    sync: ArtifactFileSync,
  ) => Promise<WorkStudioDraft<TJournalEntry> | null>;
  readonly onRecoveryClean?: () => boolean;
}

export interface UseWorkStudioSessionOptions {
  readonly kind: WorkOfficeStudioKind;
  readonly props: WorkOfficeStudioBaseProps & { readonly onRefused: (reason: string) => void };
  readonly requireApiForRevisionCheck?: boolean;
}

export function useWorkStudioSession<TEditor, TJournalEntry = WorkStudioQueuedJournalEntry>(
  options: UseWorkStudioSessionOptions,
) {
  const { kind, props } = options;
  const refreshUrl = useAssetUrlRefresh(props.environmentId, props.resource);
  const writeFile = useAtomCommand(projectEnvironment.writeFile, { reportFailure: false });
  const historyTransport = useWorkHistoryTransport();
  const latest = useRef({ refreshUrl, writeFile, historyTransport, props });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Publishes this render's callbacks to the long-lived file sync ports.
  useEffect(() => {
    latest.current = { refreshUrl, writeFile, historyTransport, props };
  });

  const handlersRef = useRef<WorkStudioHandlers<TEditor, TJournalEntry> | null>(null);
  const workerRoot = useRef<Root | null>(null);
  const [draftKey] = useState(
    () =>
      `${kind}:${
        props.threadRef
          ? getWorkEditorMountKey(props.threadRef, props.relativePath)
          : JSON.stringify([props.environmentId, props.cwd, props.relativePath])
      }`,
  );
  const [initial, setInitial] = useState<WorkStudioInitialState<TJournalEntry>>({
    status: "loading",
  });
  const [api, setApi] = useState<TEditor | null>(null);
  const [syncState, setSyncState] = useState<ArtifactFileSyncState>({
    conflict: false,
    saveFailed: false,
  });
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [conflictSha256, setConflictSha256] = useState<string>();
  const [conflictByAssistant, setConflictByAssistant] = useState(false);
  const [liveUndoHint, setLiveUndoHint] = useState(false);

  const apiRef = useRef<TEditor | null>(null);
  const [firstReady] = useState(() => Promise.withResolvers<boolean>());
  const syncRef = useRef<ArtifactFileSync | null>(null);
  const registrationRef = useRef<ReturnType<typeof attachWorkEditor> | null>(null);
  const reloadRegistrationRef = useRef<(() => void) | null>(null);
  const manualDirtyRef = useRef(false);
  const closingRef = useRef(false);
  const pendingDraftRef = useRef<WorkStudioDraft<TJournalEntry> | null>(null);
  const recoveryRef = useRef<Uint8Array | null>(null);
  const ownVersionsRef = useRef(new Set<string>());
  const liveDepthRef = useRef(0);
  const reloadingRef = useRef(false);
  const versionsDuringLiveRef = useRef<string[]>([]);
  const refusedRef = useRef(false);
  const liveUndoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Serializes prop-driven reloads (Sheets/Slides) so overlapping version restores never collide.
  const queuedReloadBytesRef = useRef<Uint8Array | null>(null);
  const propReloadDoneRef = useRef<(() => void) | null>(null);
  const reloadPromiseRef = useRef<Promise<void>>(Promise.resolve());

  const refuse = (reason: string) => {
    if (refusedRef.current) return;
    refusedRef.current = true;
    latest.current.props.onRefused(reason);
  };

  const updateView = (
    patch: Parameters<ReturnType<typeof useWorkFileViewStore.getState>["updateFileView"]>[2],
  ) => {
    const current = latest.current.props;
    if (current.threadRef === undefined) return;
    useWorkFileViewStore.getState().updateFileView(current.threadRef, current.relativePath, patch);
  };

  const queueJournal = (entries: ReadonlyArray<WorkStudioQueuedJournalEntry>) => {
    const ref = latest.current.props.threadRef;
    if (ref !== undefined && entries.length > 0) queueWorkUserEdits(ref, [...entries]);
  };

  const readDisk = async (): Promise<Uint8Array> => {
    const url = await latest.current.refreshUrl();
    if (!url) throw new Error("The file is unavailable.");
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) throw new Error("The file could not be loaded.");
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > OFFICE_PREVIEW_MAX_BYTES) throw new Error("The file is too large.");
    return bytes;
  };

  const markManualEdit = () => {
    manualDirtyRef.current = true;
    syncRef.current?.edited();
    setDirty(true);
    updateView({ dirty: true });
    registrationRef.current?.refresh();
  };

  const triggerLiveUndoHint = () => {
    setLiveUndoHint(true);
    if (liveUndoTimerRef.current !== null) clearTimeout(liveUndoTimerRef.current);
    liveUndoTimerRef.current = setTimeout(() => setLiveUndoHint(false), LIVE_UNDO_HINT_MS);
  };

  const handleLiveApplied = ({ undoable }: { readonly undoable: boolean }) => {
    const sync = syncRef.current;
    if (!sync) return;
    setDirty(sync.dirty);
    registrationRef.current?.refresh();
    updateView({ dirty: sync.dirty });
    if (undoable) triggerLiveUndoHint();
  };

  const markLiveDirty = () => {
    setDirty(true);
    updateView({ dirty: true });
    registrationRef.current?.refresh();
  };

  const runLiveMutation = async <T>(
    mutation: () => Promise<T>,
    hooks?: {
      readonly extractVersion?: (result: T) => string | undefined;
      readonly afterMutation?: () => Promise<void>;
    },
  ): Promise<T> => {
    liveDepthRef.current += 1;
    versionsDuringLiveRef.current = [];
    let resultVersion: string | undefined;
    return withCleanup(
      async () => {
        const result = await mutation();
        resultVersion = hooks?.extractVersion
          ? hooks.extractVersion(result)
          : typeof (result as { version?: unknown })?.version === "string"
            ? (result as { version: string }).version
            : undefined;
        if (resultVersion !== undefined && !versionsDuringLiveRef.current.includes(resultVersion)) {
          const recent = ownVersionsRef.current;
          recent.add(resultVersion);
          if (recent.size > 64) recent.delete(recent.values().next().value!);
        }
        return result;
      },
      async () => {
        liveDepthRef.current -= 1;
        const seen = versionsDuringLiveRef.current;
        versionsDuringLiveRef.current = [];
        if (seen.some((version) => version !== resultVersion)) markManualEdit();
        if (hooks?.afterMutation) await hooks.afterMutation();
      },
    );
  };

  const runWithinLiveDepth = async <T>(fn: () => Promise<T>): Promise<T> => {
    liveDepthRef.current += 1;
    return withCleanup(fn, () => {
      liveDepthRef.current -= 1;
      versionsDuringLiveRef.current = [];
    });
  };

  const handleDocumentVersion = (
    version: string,
    opts?: { readonly includeReloading?: boolean; readonly onNonLive?: () => void },
  ) => {
    if (liveDepthRef.current > 0 || (opts?.includeReloading === true && reloadingRef.current)) {
      versionsDuringLiveRef.current.push(version);
      return;
    }
    opts?.onNonLive?.();
    if (ownVersionsRef.current.has(version)) {
      ownVersionsRef.current.delete(version);
      return;
    }
    markManualEdit();
  };

  const write = async (request: ArtifactWriteRequest): Promise<ArtifactWriteOutcome> => {
    const { writeFile: run, props: current } = latest.current;
    setSaving(true);
    const writeToken = handlersRef.current?.beforeWrite?.();
    let outcome: ArtifactWriteOutcome;
    try {
      const result = await run({
        environmentId: current.environmentId,
        input: {
          cwd: current.cwd,
          relativePath: current.relativePath,
          contents: bytesToBase64(request.bytes),
          encoding: "base64",
          expectedSha256: request.baseSha256,
          requestId: request.requestId,
          ...(current.threadRef === undefined ? {} : { threadId: current.threadRef.threadId }),
          ...(request.liveRequestIds.length > 0
            ? { liveRequestIds: [...request.liveRequestIds] }
            : {}),
        },
      });
      if (result._tag === "Success") {
        outcome =
          result.value.alreadyCommitted && result.value.resultSha256 !== undefined
            ? {
                status: "already_committed",
                resultSha256: result.value.resultSha256,
                currentSha256: result.value.currentSha256 ?? null,
              }
            : {
                status: "saved",
                ...(result.value.resultSha256 === undefined
                  ? {}
                  : { resultSha256: result.value.resultSha256 }),
              };
      } else if (isAtomCommandInterrupted(result)) {
        outcome = { status: "failed" };
      } else {
        outcome = isStaleWrite(squashAtomCommandFailure(result))
          ? { status: "stale" }
          : { status: "failed" };
      }
    } catch {
      outcome = { status: "failed" };
    }
    setSaving(false);
    handlersRef.current?.afterWrite?.(outcome, writeToken);
    return outcome;
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loads the file's bytes once per mount; later disk changes go through the sync controller.
  useEffect(() => {
    let cancelled = false;
    const closing = closingFiles.get(draftKey) as
      | Promise<WorkStudioDraft<TJournalEntry> | null>
      | undefined;
    void Promise.resolve(closing)
      .then(async (draft) => {
        if (cancelled) return;
        const bytes = draft?.bytes ?? (await readDisk());
        const sha256 = draft?.sha256 ?? (await sha256Hex(bytes));
        if (cancelled) return;
        pendingDraftRef.current = draft ?? null;
        setInitial({ status: "ready", bytes, sha256, ...(draft ? { draft } : {}) });
        updateView({ baseSha256: sha256 });
        handlersRef.current?.onInitialLoaded?.({
          bytes,
          sha256,
          draft: draft ?? null,
          isCancelled: () => cancelled,
        });
      })
      .catch(() => {
        if (!cancelled) setInitial({ status: "failed" });
      });
    return () => {
      cancelled = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- The panel remounts the editor for another file.
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A file the studio cannot read falls back to the read-only viewer.
  useEffect(() => {
    if (initial.status === "failed") refuse("load");
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- refuse reads the latest props.
  }, [initial.status]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Owns the file sync controller and broker registration for the loaded document, and saves pending edits when the panel closes.
  useEffect(() => {
    if (initial.status !== "ready") return;
    let registration: ReturnType<typeof attachWorkEditor> | undefined;
    // Restore can arrive while the worker is still opening an external replacement.
    // Overlapping loads reject the first promise and incorrectly mark the file refused.
    let reload = Promise.resolve();
    reloadPromiseRef.current = reload;
    queuedReloadBytesRef.current = null;
    propReloadDoneRef.current = null;

    const sync = new ArtifactFileSync(
      {
        serialize: () => handlersRef.current?.serialize() ?? Promise.resolve(null),
        load: (bytes) => {
          const mode = handlersRef.current?.reloadMode;
          if (mode === undefined) return;
          if (mode.kind === "async") {
            if (!mode.canReload()) return;
            reloadingRef.current = true;
            mode.onBeforeStart?.();
            liveDepthRef.current += 1;
            const pending = reload
              .then(() => {
                const currentMode = handlersRef.current?.reloadMode;
                return currentMode?.kind === "async" ? currentMode.apply(bytes) : undefined;
              })
              .catch(() => {
                if (reload === pending) refuse("reload");
              })
              .finally(() => {
                liveDepthRef.current -= 1;
                if (reload !== pending) return;
                reloadingRef.current = false;
                versionsDuringLiveRef.current = [];
                setDirty(syncRef.current?.dirty ?? false);
              });
            reload = pending;
            reloadPromiseRef.current = pending;
            return;
          }
          // Prop-driven reload: if a reload is already in flight, coalesce into the queued slot
          // and apply it as soon as `onReady` finishes the current worker open.
          if (reloadingRef.current) {
            queuedReloadBytesRef.current = bytes.slice();
            return;
          }
          reloadingRef.current = true;
          mode.onBeforeStart();
          ownVersionsRef.current.clear();
          pendingDraftRef.current = null;
          recoveryRef.current = null;
          setLiveUndoHint(false);
          reload = new Promise<void>((resolve) => {
            propReloadDoneRef.current = resolve;
          });
          reloadPromiseRef.current = reload;
          mode.onApplyBytes(bytes.slice());
        },
        write,
        // History can request a restore while the initial worker is still opening. Once
        // sync adopts a hash, the editor must be able to accept the corresponding bytes.
        readDisk: async () => {
          if (!(await firstReady.promise)) throw new Error("Studio closed before opening.");
          return readDisk();
        },
        onStateChange: (next) => {
          if (
            recoveryRef.current !== null &&
            !sync.dirty &&
            !next.saveFailed &&
            !next.conflict &&
            (handlersRef.current?.onRecoveryClean?.() ?? true)
          ) {
            refuse("engine");
          }
          setSyncState(next);
          setDirty(sync.dirty);
          setConflictSha256(sync.conflictDisk?.sha256);
          updateView({ dirty: sync.dirty, baseSha256: sync.baseSha256 });
          registration?.refresh();
        },
        onAdopt: (event) => {
          const current = latest.current.props;
          if (event.cause === "disk" && current.threadRef !== undefined) {
            reportWorkEditorReloaded(current.threadRef, current.relativePath, event);
          }
        },
      },
      initial.sha256,
    );
    syncRef.current = sync;
    closingRef.current = false;
    const current = latest.current.props;
    if (current.threadRef !== undefined) {
      const editor = studioEditor(sync, {
        flush: () =>
          handlersRef.current?.flushFromBroker
            ? handlersRef.current.flushFromBroker(sync)
            : sync.flush(),
        lookupLiveRequest: (requestId: string) => sync.lookupLiveRequest(requestId),
        liveEdit: (event: WorkPanelBrokerLiveEditRequest) => handlersRef.current!.liveEdit(event),
      });
      registration = attachWorkEditor(current.threadRef, current.relativePath, editor);
      registrationRef.current = registration;
      reloadRegistrationRef.current = registerWorkEditorReload(
        current.threadRef,
        current.relativePath,
        sync,
      );
    }
    return () => {
      closingRef.current = true;
      firstReady.resolve(false);
      queuedReloadBytesRef.current = null;
      propReloadDoneRef.current?.();
      propReloadDoneRef.current = null;
      reloadRegistrationRef.current?.();
      reloadRegistrationRef.current = null;
      registration?.dispose();
      if (registrationRef.current === registration) registrationRef.current = null;
      const root = workerRoot.current;
      workerRoot.current = null;
      const editor = apiRef.current;
      const close = async (): Promise<WorkStudioDraft<TJournalEntry> | null> => {
        if (!editor) return pendingDraftRef.current ?? initial.draft ?? null;
        await reloadPromiseRef.current;
        await handlersRef.current?.waitBeforeCloseFlush?.(editor);
        const result = await sync.flushForClose();
        if (result.status === "clean") return null;
        return (await handlersRef.current?.buildCloseDraft(editor, sync)) ?? null;
      };
      const closing = close()
        .catch(() => pendingDraftRef.current ?? initial.draft ?? null)
        .finally(() => {
          syncRef.current = null;
          sync.dispose();
          root?.unmount();
        });
      closingFiles.set(draftKey, closing as Promise<WorkStudioDraft<unknown> | null>);
      void closing.then((draft) => {
        if (!draft && closingFiles.get(draftKey) === closing) closingFiles.delete(draftKey);
      });
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- The ports read the latest props through refs.
  }, [initial, firstReady]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Re-binds the broker and restore registrations in place when an atomic starter rename changes relativePath without reloading bytes.
  useEffect(() => {
    registrationRef.current?.rebind(props.relativePath);
    const sync = syncRef.current;
    if (sync === null || props.threadRef === undefined || reloadRegistrationRef.current === null) {
      return;
    }
    reloadRegistrationRef.current();
    reloadRegistrationRef.current = registerWorkEditorReload(
      props.threadRef,
      props.relativePath,
      sync,
    );
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- threadRef is fixed for the editor's mount.
  }, [props.relativePath]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Asks version history whether the newer file came from the assistant, to word the conflict choices.
  useEffect(() => {
    const sync = syncRef.current;
    const { historyTransport: transport, props: current } = latest.current;
    if (!syncState.conflict || sync === null || current.threadRef === undefined) {
      setConflictByAssistant(false);
      return;
    }
    let cancelled = false;
    setConflictByAssistant(false);
    const loadedSha256 = sync.baseSha256;
    void transport
      .list({
        environmentId: current.environmentId,
        threadId: current.threadRef.threadId,
        cwd: current.cwd,
        relativePath: props.relativePath,
      })
      .then((listing) => {
        if (!cancelled) {
          setConflictByAssistant(
            conflictSha256 === listing.currentSha256 &&
              replacementKind(loadedSha256, listing.currentSha256, listing.entries) === "assistant",
          );
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [syncState.conflict, conflictSha256, props.relativePath]);

  const seenRevision = useRef(props.revision);
  const seenRefreshRevision = useRef(props.refreshRevision);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A new file revision or explicit refresh asks the controller to compare the disk with what the editor holds.
  useEffect(() => {
    if (initial.status !== "ready") return;
    if (options.requireApiForRevisionCheck && api === null) return;
    const sync = syncRef.current;
    if (!sync) return;
    if (
      seenRevision.current === props.revision &&
      seenRefreshRevision.current === props.refreshRevision
    ) {
      return;
    }
    seenRevision.current = props.revision;
    seenRefreshRevision.current = props.refreshRevision;
    void sync.diskChanged();
  }, [
    api,
    initial.status,
    options.requireApiForRevisionCheck,
    props.revision,
    props.refreshRevision,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Clears the live-undo hint timer when the editor unmounts.
  useEffect(
    () => () => {
      if (liveUndoTimerRef.current !== null) clearTimeout(liveUndoTimerRef.current);
    },
    [],
  );

  const setHandlers = (handlers: WorkStudioHandlers<TEditor, TJournalEntry>) => {
    handlersRef.current = handlers;
  };

  /**
   * Called in `onReady` for prop-reloaded engines (Sheets/Slides).
   * Returns `true` if a queued restore reload was immediately dispatched (caller should stay in reload state).
   */
  const finishPropReload = (onSettled: () => void): boolean => {
    if (!reloadingRef.current) return false;
    const queued = queuedReloadBytesRef.current;
    if (queued !== null && handlersRef.current?.reloadMode.kind === "prop") {
      queuedReloadBytesRef.current = null;
      handlersRef.current.reloadMode.onBeforeStart();
      handlersRef.current.reloadMode.onApplyBytes(queued);
      return true;
    }
    reloadingRef.current = false;
    versionsDuringLiveRef.current = [];
    manualDirtyRef.current = false;
    onSettled();
    setDirty(syncRef.current?.dirty ?? false);
    propReloadDoneRef.current?.();
    propReloadDoneRef.current = null;
    return false;
  };

  const resumeDraftOnReady = (
    draft: WorkStudioDraft<TJournalEntry> | null | undefined,
    onAdoptJournal: (journal: ReadonlyArray<TJournalEntry>) => void,
  ) => {
    if (!draft || !syncRef.current) return;
    pendingDraftRef.current = null;
    closingFiles.delete(draftKey);
    onAdoptJournal(draft.journal);
    syncRef.current.resumeDraft(draft.liveRequestIds);
    setDirty(true);
    registrationRef.current?.refresh();
    void syncRef.current.diskChanged();
  };

  const handleEngineRecoveryError = (
    hasFatalFailure: boolean,
    recoverBytes?: () => Promise<{ readonly bytes: Uint8Array }>,
  ) => {
    if (!hasFatalFailure) return;
    const sync = syncRef.current;
    if (sync === null || !sync.dirty) {
      refuse("engine");
      return;
    }
    if (recoverBytes === undefined) {
      void sync
        .flush()
        .catch(() => undefined)
        .then((result) => {
          if (result?.status === "clean") refuse("engine");
        });
      return;
    }
    void recoverBytes()
      .then(async ({ bytes }) => {
        recoveryRef.current = bytes;
        if ((await sync.flushForClose()).status === "clean") refuse("engine");
      })
      .catch(() => refuse("engine"));
  };

  const fileName = displayFileName(props.relativePath);
  const saveStatus: StudioSaveStatusValue = syncState.saveFailed
    ? "failed"
    : saving
      ? "saving"
      : dirty
        ? "unsaved"
        : "saved";

  return {
    fileName,
    workerRoot,
    initial,
    api,
    saveStatus,
    liveUndoHint,
    conflict: {
      open: syncState.conflict,
      conflictSha256,
      byAssistant: conflictByAssistant,
      conflictDisk: () => syncRef.current?.conflictDisk ?? null,
      keepMine: () => syncRef.current?.keepMine() ?? Promise.resolve({ status: "failed" as const }),
      reloadFromDisk: () => syncRef.current?.reloadFromDisk() ?? Promise.resolve(),
      serialize: async () =>
        handlersRef.current?.serializeForConflict
          ? handlersRef.current.serializeForConflict()
          : (handlersRef.current?.serialize() ?? null),
    },
    getApi: () => apiRef.current,
    setReadyApi: (ready: TEditor | null) => {
      apiRef.current = ready;
      if (ready !== null) firstReady.resolve(true);
      setApi(ready);
    },
    clearApiIfCurrent: (ready: TEditor) => {
      if (apiRef.current === ready) {
        apiRef.current = null;
        return true;
      }
      return false;
    },
    getSync: () => syncRef.current,
    flushSync: () => {
      void syncRef.current?.flush();
    },
    isReloading: () => reloadingRef.current,
    isClosing: () => closingRef.current,
    isLiveActive: () => liveDepthRef.current > 0,
    isManualDirty: () => manualDirtyRef.current,
    setManualDirty: (value: boolean) => {
      manualDirtyRef.current = value;
    },
    getRecoveryBytes: () => recoveryRef.current,
    getPendingDraft: () => pendingDraftRef.current,
    setHandlers,
    refuse,
    updateView,
    queueJournal,
    markManualEdit,
    markLiveDirty,
    handleLiveApplied,
    runLiveMutation,
    runWithinLiveDepth,
    handleDocumentVersion,
    finishPropReload,
    resumeDraftOnReady,
    handleEngineRecoveryError,
  };
}

/** Publishes format-specific sync handlers into `session` before mount effects run. */
export function useBindWorkStudioHandlers<TEditor, TJournalEntry>(
  session: {
    readonly setHandlers: (handlers: WorkStudioHandlers<TEditor, TJournalEntry>) => void;
  },
  handlers: WorkStudioHandlers<TEditor, TJournalEntry>,
): void {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps the latest format-specific handlers available to the long-lived sync controller.
  useLayoutEffect(() => {
    session.setHandlers(handlers);
  });
}
