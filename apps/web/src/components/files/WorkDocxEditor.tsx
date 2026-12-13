import type {
  AssetResource,
  EnvironmentId,
  ScopedThreadRef,
  WorkPanelHighlightTarget,
} from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import "@docx-editor.dev/react/styles.css";
import {
  DocxEditor,
  type Editor,
  useChromeTranslate,
  useOpenFailure,
} from "@docx-editor.dev/react";
import { T } from "gt-react";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

import { useAssetUrlRefresh } from "~/assets/assetUrls";
import { Button } from "~/components/ui/button";
import { useTheme } from "~/hooks/useTheme";
import { projectEnvironment } from "~/state/projects";
import { useAtomCommand } from "~/state/use-atom-command";

import { extractDocumentTitleFromOoxmlBytes } from "~/atum/documentTitle";
import { attachWorkEditor } from "~/atum/workPanelTransport";
import { findAndFlashTextInContainer, flashWorkHighlightElement } from "~/atum/workHighlight";
import { getWorkEditorMountKey, useWorkFileViewStore } from "~/atum/workPanel";
import { WorkConflictResolver } from "~/atum/WorkConflictResolver";
import {
  registerWorkEditorReload,
  reportWorkEditorReloaded,
  useWorkHistoryTransport,
} from "~/atum/workVersionHistory";
import { displayFileName, replacementKind } from "~/atum/workVersionHistory.logic";
import {
  bytesToBase64,
  DocxFileSync,
  type DocxFileSyncState,
  type DocxWriteOutcome,
  sha256Hex,
} from "./docxFileSync";
import { FileSurfaceLoading } from "./fileSurfaceChrome";
import { OFFICE_PREVIEW_MAX_BYTES } from "./officePreviewProtocol";

// A tab switch unmounts the editor. A conflicted buffer cannot flush on unmount,
// so retain its serialized document and original base until the tab opens again.
const conflictDrafts = new Map<string, Promise<{ bytes: Uint8Array; sha256: string } | null>>();

export interface WorkDocxEditorProps {
  readonly environmentId: EnvironmentId;
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly resource: AssetResource;
  readonly cwd: string;
  readonly relativePath: string;
  /** Moves when the file changes on disk, including after our own saves. */
  readonly revision: string | null;
  /** Increments when an explicit refresh is requested (e.g. work_open_file refresh: true). */
  readonly refreshRevision?: number | undefined;
  readonly initialPage?: number | undefined;
  readonly targetPage?: number | undefined;
  readonly highlight?: WorkPanelHighlightTarget | undefined;
  readonly navigationRequestId?: number | undefined;
  /** The read-only viewer, shown when the editor cannot open this file. */
  readonly fallback: ReactNode;
}

function isStaleWrite(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "failure" in error &&
    (error as { readonly failure?: unknown }).failure === "stale_file"
  );
}

/** Reports a refused open (corrupt or unsupported file) so the panel can fall back. */
function OpenFailureWatch(props: { readonly onFailure: () => void }) {
  const { failure } = useOpenFailure();
  const { onFailure } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Hands the editor's refused open to the panel, which swaps in the read-only viewer.
  useEffect(() => {
    if (failure) onFailure();
  }, [failure, onFailure]);
  return null;
}

function EditorToolbar() {
  return <DocxEditor.Toolbar t={useChromeTranslate()} />;
}

/**
 * Work's hand-editable .docx: the EigenPal editor (Apache-2.0, used unmodified) on the file's
 * real bytes. Edits autosave through projects.writeFile guarded by the loaded bytes' hash, so a
 * save never overwrites a newer agent edit.
 */
export default function WorkDocxEditor(props: WorkDocxEditorProps) {
  const { resolvedTheme } = useTheme();
  const refreshUrl = useAssetUrlRefresh(props.environmentId, props.resource);
  const writeFile = useAtomCommand(projectEnvironment.writeFile, { reportFailure: false });
  const historyTransport = useWorkHistoryTransport();
  // The autosave controller outlives renders; its ports read the newest URL minting and props.
  const latest = useRef({ refreshUrl, writeFile, props, historyTransport });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Publishes this render's callbacks to the long-lived autosave ports.
  useEffect(() => {
    latest.current = { refreshUrl, writeFile, props, historyTransport };
  });
  const [draftKey] = useState(() =>
    props.threadRef ? getWorkEditorMountKey(props.threadRef, props.relativePath) : null,
  );
  const [initial, setInitial] = useState<
    | { readonly status: "loading" }
    | {
        readonly status: "ready";
        readonly bytes: Uint8Array;
        readonly sha256: string;
        readonly resumed?: boolean;
      }
    | { readonly status: "failed" }
  >({ status: "loading" });
  const [state, setState] = useState<DocxFileSyncState>({ conflict: false, saveFailed: false });
  const [conflictSha256, setConflictSha256] = useState<string>();
  const [conflictByAssistant, setConflictByAssistant] = useState(false);
  const reloadRegistrationRef = useRef<(() => void) | null>(null);
  const editorRef = useRef<Editor | null>(null);
  const syncRef = useRef<DocxFileSync | null>(null);
  const registrationRef = useRef<ReturnType<typeof attachWorkEditor> | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const lastHandledHighlightKeyRef = useRef<string | null>(null);
  const [editorReady, setEditorReady] = useState(false);
  const [initialPage] = useState(props.initialPage);
  const [reloadScrollTick, setReloadScrollTick] = useState(0);
  const lastHandledNavKeyRef = useRef<string | null>(null);

  const readDisk = async (): Promise<Uint8Array> => {
    const url = await latest.current.refreshUrl();
    if (!url) throw new Error("The file is unavailable.");
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) throw new Error("The file could not be loaded.");
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > OFFICE_PREVIEW_MAX_BYTES) throw new Error("The file is too large.");
    return bytes;
  };

  const write = async (
    bytes: Uint8Array,
    expectedSha256: string,
    meta?: {
      readonly requestId: string;
      readonly liveRequestIds: ReadonlyArray<string>;
    },
  ): Promise<DocxWriteOutcome> => {
    const { writeFile: run, props: current } = latest.current;
    const result = await run({
      environmentId: current.environmentId,
      input: {
        cwd: current.cwd,
        relativePath: current.relativePath,
        contents: bytesToBase64(bytes),
        encoding: "base64",
        expectedSha256,
        ...(current.threadRef === undefined ? {} : { threadId: current.threadRef.threadId }),
        ...(meta?.requestId === undefined ? {} : { requestId: meta.requestId }),
        ...(meta !== undefined && meta.liveRequestIds.length > 0
          ? { liveRequestIds: [...meta.liveRequestIds] }
          : {}),
      },
    });
    if (result._tag === "Success") {
      if (result.value.alreadyCommitted && result.value.resultSha256 !== undefined) {
        return {
          status: "already_committed",
          resultSha256: result.value.resultSha256,
          currentSha256: result.value.currentSha256 ?? null,
        };
      }
      return {
        status: "saved",
        ...(result.value.resultSha256 === undefined
          ? {}
          : { resultSha256: result.value.resultSha256 }),
      };
    }
    if (isAtomCommandInterrupted(result)) return "failed";
    return isStaleWrite(squashAtomCommandFailure(result)) ? "stale" : "failed";
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loads the file's bytes once per mount; later disk changes go through the sync controller.
  useEffect(() => {
    let cancelled = false;
    const pending = draftKey === null ? undefined : conflictDrafts.get(draftKey);
    void Promise.resolve(pending)
      .then(async (draft) => {
        const bytes = draft?.bytes ?? (await readDisk());
        const sha256 = draft?.sha256 ?? (await sha256Hex(bytes));
        if (!cancelled) {
          setInitial({ status: "ready", bytes, sha256, resumed: !!draft });
          if (draftKey && pending && conflictDrafts.get(draftKey) === pending)
            conflictDrafts.delete(draftKey);
          const currentProps = latest.current.props;
          if (currentProps.threadRef !== undefined) {
            useWorkFileViewStore
              .getState()
              .updateFileView(currentProps.threadRef, currentProps.relativePath, {
                mode: "edit",
                baseSha256: sha256,
              });
            void extractDocumentTitleFromOoxmlBytes(currentProps.relativePath, bytes).then(
              (title) => {
                if (!cancelled && title !== null && currentProps.threadRef !== undefined) {
                  useWorkFileViewStore
                    .getState()
                    .setDocumentTitle(currentProps.threadRef, currentProps.relativePath, title);
                }
              },
            );
          }
        }
      })
      .catch(() => {
        if (!cancelled) setInitial({ status: "failed" });
      });
    return () => {
      cancelled = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- The panel remounts the editor for another file.
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Owns the autosave controller for the loaded document and saves pending edits when the panel closes.
  useEffect(() => {
    if (initial.status !== "ready") return;
    let registration: ReturnType<typeof attachWorkEditor> | undefined;
    const sync = new DocxFileSync(
      {
        serialize: async () => {
          const buffer = await editorRef.current?.save();
          return buffer ? new Uint8Array(buffer) : null;
        },
        load: (bytes) => editorRef.current?.load(bytes),
        write,
        readDisk,
        onStateChange: (next) => {
          setState(next);
          setConflictSha256(sync.conflictDisk?.sha256);
          const latestProps = latest.current.props;
          if (latestProps.threadRef !== undefined) {
            useWorkFileViewStore
              .getState()
              .updateFileView(latestProps.threadRef, latestProps.relativePath, {
                dirty: sync.dirty,
                baseSha256: sync.baseSha256,
              });
          }
          registration?.refresh();
        },
        onAdopt: (event) => {
          const latestProps = latest.current.props;
          if (event.cause === "disk" && latestProps.threadRef !== undefined) {
            reportWorkEditorReloaded(latestProps.threadRef, latestProps.relativePath, event);
          }
        },
      },
      initial.sha256,
    );
    syncRef.current = sync;
    if (initial.resumed) {
      sync.edited();
      void sync.diskChanged();
    }
    const current = latest.current.props;
    if (current.threadRef) {
      registration = attachWorkEditor(current.threadRef, current.relativePath, sync);
      registrationRef.current = registration;
      reloadRegistrationRef.current = registerWorkEditorReload(
        current.threadRef,
        current.relativePath,
        sync,
      );
    }
    return () => {
      reloadRegistrationRef.current?.();
      reloadRegistrationRef.current = null;
      registration?.dispose();
      if (registrationRef.current === registration) {
        registrationRef.current = null;
      }
      syncRef.current = null;
      void sync
        .flush()
        .catch(() => undefined)
        .finally(() => sync.dispose());
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- The ports read the latest props through refs.
  }, [initial]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Serialize before the child editor is torn down on a tab switch.
  useLayoutEffect(
    () => () => {
      const sync = syncRef.current;
      const editor = editorRef.current;
      if (!draftKey || !sync?.conflictDisk || !sync.dirty || !editor) return;
      const sha256 = sync.baseSha256;
      conflictDrafts.set(
        draftKey,
        editor.save().then(
          (buffer) => (buffer ? { bytes: new Uint8Array(buffer), sha256 } : null),
          () => null,
        ),
      );
    },
    [draftKey],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Re-binds the broker registration in place when an atomic starter rename changes relativePath without reloading bytes.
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
    const { props: current, historyTransport: transport } = latest.current;
    if (!state.conflict || sync === null || current.threadRef === undefined) {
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
  }, [state.conflict, conflictSha256, props.relativePath]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Scrolls to and briefly flashes the highlighted text target when work_open_file includes highlight.
  useEffect(() => {
    if (!editorReady || !props.highlight) return;
    const container = containerRef.current;
    if (!container) return;
    const key = `${props.navigationRequestId ?? 0}:${JSON.stringify(props.highlight)}`;
    if (lastHandledHighlightKeyRef.current === key) return;
    lastHandledHighlightKeyRef.current = key;
    if (props.highlight.kind === "text") {
      return findAndFlashTextInContainer(container, props.highlight);
    }
    return flashWorkHighlightElement(container, { scroll: false });
  }, [editorReady, props.highlight, props.navigationRequestId]);

  const seenRevision = useRef(props.revision);
  const seenRefreshRevision = useRef(props.refreshRevision);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A new file revision or explicit refresh asks the controller to compare the disk with what the editor holds.
  useEffect(() => {
    if (initial.status !== "ready") return;
    const sync = syncRef.current;
    if (!sync) return;
    const revisionChanged = seenRevision.current !== props.revision;
    const refreshChanged = seenRefreshRevision.current !== props.refreshRevision;
    if (!revisionChanged && !refreshChanged) return;
    seenRevision.current = props.revision;
    seenRefreshRevision.current = props.refreshRevision;
    if (!refreshChanged) {
      void sync.diskChanged();
      return;
    }
    const requestNavKey =
      props.targetPage !== undefined && Number.isFinite(props.targetPage)
        ? `${props.navigationRequestId ?? 0}:${Math.max(1, Math.trunc(props.targetPage))}`
        : null;
    void sync.diskChanged().then(() => {
      if (syncRef.current !== sync) return;
      if (requestNavKey === null) return;
      const current = latest.current.props;
      const currentNavKey =
        current.targetPage !== undefined && Number.isFinite(current.targetPage)
          ? `${current.navigationRequestId ?? 0}:${Math.max(1, Math.trunc(current.targetPage))}`
          : null;
      if (currentNavKey === requestNavKey) {
        setReloadScrollTick((tick) => tick + 1);
      }
    });
  }, [
    initial.status,
    props.revision,
    props.refreshRevision,
    props.targetPage,
    props.navigationRequestId,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Scrolls the mounted DOCX editor to the requested target page or restored initial page without remounting.
  useEffect(() => {
    const editor = editorRef.current;
    const effectivePage =
      props.targetPage !== undefined && Number.isFinite(props.targetPage)
        ? props.targetPage
        : initialPage !== undefined && Number.isFinite(initialPage)
          ? initialPage
          : undefined;
    if (!editorReady || !editor || effectivePage === undefined) {
      return;
    }
    const requested = Math.max(1, Math.trunc(effectivePage));
    const navKey = `${props.targetPage !== undefined ? (props.navigationRequestId ?? 0) : "init"}:${requested}:${reloadScrollTick}`;
    if (lastHandledNavKeyRef.current === navKey) return;
    const tryScroll = () => {
      if (editor.snapshot().isOpening) return false;
      const totalPages = editor.getTotalPages();
      if (totalPages <= 0) return false;
      const target = Math.min(requested, totalPages);
      if (editor.scrollToPage(target)) {
        lastHandledNavKeyRef.current = navKey;
        if (props.threadRef !== undefined) {
          useWorkFileViewStore
            .getState()
            .updateFileView(props.threadRef, props.relativePath, { page: target });
        }
        return true;
      }
      return false;
    };
    if (tryScroll()) return;
    let cancelled = false;
    let unsubscribeChange: (() => void) | undefined;
    let unsubscribeSelection: (() => void) | undefined;
    const cleanup = () => {
      unsubscribeChange?.();
      unsubscribeChange = undefined;
      unsubscribeSelection?.();
      unsubscribeSelection = undefined;
    };
    const retry = () => {
      if (cancelled || lastHandledNavKeyRef.current === navKey) return;
      if (tryScroll()) cleanup();
    };
    unsubscribeChange = editor.on("change", retry);
    unsubscribeSelection = editor.on("selectionChange", retry);
    const frameId = requestAnimationFrame(retry);
    return () => {
      cancelled = true;
      cancelAnimationFrame(frameId);
      cleanup();
    };
  }, [
    editorReady,
    initialPage,
    props.targetPage,
    props.navigationRequestId,
    props.threadRef,
    props.relativePath,
    reloadScrollTick,
  ]);

  if (initial.status === "failed") return props.fallback;
  if (initial.status === "loading") return <FileSurfaceLoading />;
  return (
    <div
      ref={containerRef}
      className="flex min-h-0 flex-1 flex-col"
      data-work-docx-editor
      data-work-relative-path={props.relativePath}
      onScrollCapture={() => {
        const editor = editorRef.current;
        if (!props.threadRef || !editor || editor.snapshot().isOpening) return;
        useWorkFileViewStore.getState().updateFileView(props.threadRef, props.relativePath, {
          page: editor.getCurrentPage("viewport"),
        });
      }}
    >
      <DocxEditor.Root
        document={initial.bytes}
        mode="edit"
        colorMode={resolvedTheme === "dark" ? "dark" : "light"}
        onReady={(editor) => {
          editorRef.current = editor;
          setEditorReady(true);
        }}
        onChange={(change) => {
          // Loads and refreshes replace the document; only the person's edits need saving.
          if (change.source === undefined) {
            syncRef.current?.edited();
            const currentProps = latest.current.props;
            if (currentProps.threadRef !== undefined) {
              useWorkFileViewStore
                .getState()
                .updateFileView(currentProps.threadRef, currentProps.relativePath, {
                  dirty: true,
                });
            }
            registrationRef.current?.refresh();
          }
        }}
      >
        <OpenFailureWatch onFailure={() => setInitial({ status: "failed" })} />
        <EditorToolbar />
        {state.conflict ? (
          <WorkConflictResolver
            key={conflictSha256}
            relativePath={props.relativePath}
            fileName={displayFileName(props.relativePath)}
            byAssistant={conflictByAssistant}
            editor={{
              conflictDisk: () => syncRef.current?.conflictDisk ?? null,
              keepMine: () =>
                syncRef.current?.keepMine() ?? Promise.resolve({ status: "failed" as const }),
              reloadFromDisk: () => syncRef.current?.reloadFromDisk() ?? Promise.resolve(),
              serialize: async () => {
                const buffer = await editorRef.current?.save();
                return buffer ? new Uint8Array(buffer) : null;
              },
            }}
          />
        ) : state.saveFailed ? (
          <div
            role="alert"
            className="flex shrink-0 items-center gap-2 border-b border-warning/20 bg-warning-surface px-3 py-1.5 text-xs text-warning-foreground"
          >
            <span className="min-w-0 flex-1">
              <T>Your changes are not saved yet.</T>
            </span>
            <Button size="xs" variant="outline" onClick={() => void syncRef.current?.flush()}>
              <T>Try again</T>
            </Button>
          </div>
        ) : null}
        <DocxEditor.Viewport className="min-h-0 flex-1">
          <DocxEditor.Content />
        </DocxEditor.Viewport>
      </DocxEditor.Root>
    </div>
  );
}
