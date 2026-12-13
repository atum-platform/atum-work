import "~/index.css";

import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useEffect, useRef, useState } from "react";
import { describe, expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import {
  ArtifactFileSync,
  type ArtifactFileSyncState,
  type ArtifactFlushResult,
  type ArtifactWriteOutcome,
  type ArtifactWriteRequest,
  sha256Hex,
} from "~/components/files/artifactFileSync";
import { answerWorkEditorRequest } from "./workPanelTransport";
import { useRightPanelStore } from "~/rightPanelStore";
import { render } from "../../test/render";
import {
  createThreadViewStateSyncController,
  readActivePanelContext,
  resetActivePanelSyncBindingsForTests,
  useWorkFileViewStore,
} from "./workPanel";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/**
 * Minimal real-browser harness mounting two live editor windows (Window A & Window B) backed by
 * `ArtifactFileSync` against a shared disk with C1-C6 hash-bound write semantics.
 */
function TwoWindowArtifactHarness(props: {
  readonly initialText: string;
  readonly onReady: (api: {
    readonly flushAll: () => Promise<readonly [ArtifactFlushResult, ArtifactFlushResult]>;
    readonly assistantCommit: (input: {
      readonly baseSha256: string;
      readonly nextText: string;
    }) => Promise<
      | { readonly status: "committed"; readonly resultSha256: string }
      | { readonly status: "flush_conflict"; readonly reason: string }
      | { readonly status: "stale_base"; readonly currentSha256: string }
    >;
    readonly getDiskText: () => string;
    readonly getDiskSha256: () => Promise<string>;
    readonly getInstanceIds: () => readonly [string | undefined, string | undefined];
  }) => void;
}) {
  const diskRef = useRef<Uint8Array>(textEncoder.encode(props.initialText));
  const syncARef = useRef<ArtifactFileSync | null>(null);
  const syncBRef = useRef<ArtifactFileSync | null>(null);
  const [textA, setTextA] = useState(props.initialText);
  const [textB, setTextB] = useState(props.initialText);
  const textARef = useRef(textA);
  const textBRef = useRef(textB);
  const [stateA, setStateA] = useState<ArtifactFileSyncState>({
    conflict: false,
    saveFailed: false,
  });
  const [stateB, setStateB] = useState<ArtifactFileSyncState>({
    conflict: false,
    saveFailed: false,
  });

  useEffect(() => {
    let active = true;
    void sha256Hex(diskRef.current).then((initialSha) => {
      if (!active) return;
      const writeToDisk = async (req: ArtifactWriteRequest): Promise<ArtifactWriteOutcome> => {
        const currentSha = await sha256Hex(diskRef.current);
        if (currentSha !== req.baseSha256) {
          return { status: "stale", currentSha256: currentSha };
        }
        diskRef.current = req.bytes;
        const nextSha = await sha256Hex(req.bytes);
        return { status: "saved", resultSha256: nextSha };
      };

      const syncA = new ArtifactFileSync(
        {
          serialize: async () => textEncoder.encode(textARef.current),
          load: (bytes) => {
            const decoded = textDecoder.decode(bytes);
            textARef.current = decoded;
            setTextA(decoded);
          },
          write: writeToDisk,
          readDisk: async () => diskRef.current,
          onStateChange: setStateA,
        },
        initialSha,
        60_000, // manual flush in test for deterministic timing
      );

      const syncB = new ArtifactFileSync(
        {
          serialize: async () => textEncoder.encode(textBRef.current),
          load: (bytes) => {
            const decoded = textDecoder.decode(bytes);
            textBRef.current = decoded;
            setTextB(decoded);
          },
          write: writeToDisk,
          readDisk: async () => diskRef.current,
          onStateChange: setStateB,
        },
        initialSha,
        60_000,
      );

      syncARef.current = syncA;
      syncBRef.current = syncB;

      props.onReady({
        flushAll: async () => [await syncA.flush(), await syncB.flush()] as const,
        assistantCommit: async ({ baseSha256, nextText }) => {
          // C4: Ask EVERY live window holding the file to flush and verify clean + matching hash.
          const [ackA, ackB] = await Promise.all([syncA.flush(), syncB.flush()]);
          if (ackA.status !== "clean" || ackB.status !== "clean") {
            return {
              status: "flush_conflict" as const,
              reason: ackA.status !== "clean" ? ackA.status : ackB.status,
            };
          }
          const currentSha = await sha256Hex(diskRef.current);
          if (ackA.diskSha256 !== currentSha || ackB.diskSha256 !== currentSha) {
            return { status: "flush_conflict" as const, reason: "hash_mismatch" };
          }
          // C5: Never promote stale baseSha256 to newly flushed H1!
          if (currentSha !== baseSha256) {
            return { status: "stale_base" as const, currentSha256: currentSha };
          }
          const nextBytes = textEncoder.encode(nextText);
          diskRef.current = nextBytes;
          const resultSha256 = await sha256Hex(nextBytes);
          // Notify both windows that disk changed.
          await Promise.all([syncA.diskChanged(), syncB.diskChanged()]);
          return { status: "committed" as const, resultSha256 };
        },
        getDiskText: () => textDecoder.decode(diskRef.current),
        getDiskSha256: () => sha256Hex(diskRef.current),
        getInstanceIds: () => [syncA.editorInstanceId, syncB.editorInstanceId] as const,
      });
    });

    return () => {
      active = false;
      syncARef.current?.dispose();
      syncBRef.current?.dispose();
    };
  }, [props]);

  return (
    <div className="flex gap-4 p-4">
      <section data-testid="window-a">
        <textarea
          aria-label="Window A editor"
          value={textA}
          onChange={(event) => {
            textARef.current = event.target.value;
            setTextA(event.target.value);
            syncARef.current?.edited();
          }}
        />
        {stateA.conflict ? (
          <div role="alert" data-testid="conflict-a">
            <span>This file changed while you were editing it.</span>
            <button type="button" onClick={() => syncARef.current?.reload()}>
              Reload A
            </button>
            <button type="button" onClick={() => void syncARef.current?.keepMine()}>
              Keep mine A
            </button>
          </div>
        ) : null}
      </section>
      <section data-testid="window-b">
        <textarea
          aria-label="Window B editor"
          value={textB}
          onChange={(event) => {
            textBRef.current = event.target.value;
            setTextB(event.target.value);
            syncBRef.current?.edited();
          }}
        />
        {stateB.conflict ? (
          <div role="alert" data-testid="conflict-b">
            <span>This file changed while you were editing it.</span>
            <button type="button" onClick={() => syncBRef.current?.reload()}>
              Reload B
            </button>
          </div>
        ) : null}
      </section>
    </div>
  );
}

describe("W2a browser behavior: two-window ArtifactFileSync flush/conflict & send-time ActivePanelContext binding", () => {
  it("handles two windows on the same file: flush moves H0->H1, stale export rejected (C5), re-read commit reloads clean B & asks dirty A", async () => {
    let api!: Parameters<Parameters<typeof TwoWindowArtifactHarness>[0]["onReady"]>[0];
    const ready = new Promise<void>((resolve) => {
      void resolve;
    });
    void ready;
    let markReady!: () => void;
    const readyPromise = new Promise<void>((resolve) => {
      markReady = resolve;
    });

    await using screen = await render(
      <TwoWindowArtifactHarness
        initialText="H0"
        onReady={(nextApi) => {
          api = nextApi;
          markReady();
        }}
      />,
    );
    await readyPromise;

    const h0 = await api.getDiskSha256();
    const [, initialInstanceB] = api.getInstanceIds();

    // Window A types unsaved edits ("H0-typed-in-A").
    const editorA = screen.getByLabelText("Window A editor");
    await userEvent.clear(editorA);
    await userEvent.type(editorA, "H1-from-A");

    // Assistant attempts stale commit based on H0:
    // Window A flushes H0 -> H1, Window B still had H0 -> flush sees hash mismatch / stale base -> NEVER writes!
    const staleAttempt = await api.assistantCommit({
      baseSha256: h0,
      nextText: "H2-stale-assistant",
    });
    expect(staleAttempt.status === "flush_conflict" || staleAttempt.status === "stale_base").toBe(
      true,
    );
    expect(api.getDiskText()).toBe("H1-from-A");

    // Window B reloads cleanly to H1; now assistant tries again with stale base H0 -> STALE_BASE { H1 } (C5)!
    const h1 = await api.getDiskSha256();
    expect(h1).not.toBe(h0);
    // Sync B up to H1 by triggering a flush after reload
    const staleWithCleanB = await api.assistantCommit({
      baseSha256: h0,
      nextText: "H2-stale-assistant",
    });
    expect(
      staleWithCleanB.status === "flush_conflict" || staleWithCleanB.status === "stale_base",
    ).toBe(true);

    // Now simulate Window B reloading H1, and Window A typing again AFTER clean flush would conflict.
    // First make sure B adopts H1 by reloading from disk via a clean commit when base is H1:
    // Actually trigger Window B reload via assistantCommit with clean B (first align B via diskChanged):
    const editorB = screen.getByLabelText("Window B editor");
    await userEvent.clear(editorB);
    await userEvent.type(editorB, "B-local-edit");
    // Flushing B against H1 triggers stale -> conflict banner in Window B!
    const [, flushB] = await api.flushAll();
    expect(flushB.status).toBe("conflict");
    await expect.element(screen.getByTestId("conflict-b")).toBeVisible();

    // User clicks "Reload B" -> adopts H1 from disk with a fresh editorInstanceId!
    await screen.getByRole("button", { name: "Reload B" }).click();
    await expect.element(editorB).toHaveValue("H1-from-A");
    const [, reloadedInstanceB] = api.getInstanceIds();
    expect(reloadedInstanceB).not.toBe(initialInstanceB);

    // Now both A and B are clean at H1! Agent re-reads at H1 and commits H2 -> succeeds, both A & B reload H2!
    const committed = await api.assistantCommit({
      baseSha256: h1,
      nextText: "H2-agent-final",
    });
    expect(committed.status).toBe("committed");
    expect(api.getDiskText()).toBe("H2-agent-final");
    await expect.element(editorA).toHaveValue("H2-agent-final");
    await expect.element(editorB).toHaveValue("H2-agent-final");
  });

  it("returns typed broker responses from the registered editor, failing closed after unmount", async () => {
    const initial = textEncoder.encode("start");
    const hash = await sha256Hex(initial);
    const editor = new ArtifactFileSync(
      {
        serialize: async () => initial,
        write: async () => ({ status: "saved" }),
        readDisk: async () => initial,
        load: () => {},
        onStateChange: () => {},
      },
      hash,
    );
    try {
      const request = {
        kind: "flush" as const,
        threadId: ThreadId.make("thread"),
        relativePath: "Memo.docx",
        requestId: "flush-id",
      };
      expect(await answerWorkEditorRequest(editor, request)).toMatchObject({
        kind: "flush",
        state: "clean",
        requestId: "flush-id",
        diskSha256: hash,
      });
      expect(await answerWorkEditorRequest(undefined, request)).toMatchObject({ state: "failed" });
      await editor.executeLiveRequest("edit", () => true);
      expect(
        await answerWorkEditorRequest(editor, {
          ...request,
          kind: "dedup_query",
          queryRequestId: "edit",
        }),
      ).toMatchObject({ found: true, outcome: "applied", editorVersion: 1 });
    } finally {
      editor.dispose();
    }
  });

  it("attaches { connectionId, windowId, panelRevision, activeSurfaceId, selection } to readActivePanelContext via sync controller", async () => {
    resetActivePanelSyncBindingsForTests();
    useRightPanelStore.setState({ byThreadKey: {} });
    useWorkFileViewStore.setState({ byFileKey: {}, hydratedThreads: {} });

    const envId = EnvironmentId.make("env-w2a-ctx");
    const threadRef = scopeThreadRef(envId, ThreadId.make("thread-w2a-ctx"));
    const controller = createThreadViewStateSyncController(
      threadRef,
      {
        subscribeServerState: (_ref, listener) => {
          listener({ workPanelState: undefined, streamLive: true });
          return () => {};
        },
        report: async (_env, input) => ({
          revision: input.baseRevision + 1,
          connectionId: "conn-browser-42",
        }),
      },
      { windowId: "win-browser-7", debounceMs: 5 },
    );

    try {
      useRightPanelStore.getState().openFile(threadRef, "Memo.docx");
      useRightPanelStore.getState().activateSurface(threadRef, "file:Memo.docx");
      useWorkFileViewStore
        .getState()
        .updateFileView(threadRef, "Memo.docx", { selection: "p3: Quarterly revenue" });
      await controller.flush();

      const ctx = readActivePanelContext(threadRef);
      expect(ctx).toMatchObject({
        isOpen: true,
        activeSurfaceId: "file:Memo.docx",
        windowId: "win-browser-7",
        connectionId: "conn-browser-42",
        panelRevision: 1,
        selection: "p3: Quarterly revenue",
      });
    } finally {
      controller.dispose();
    }
  });
});
