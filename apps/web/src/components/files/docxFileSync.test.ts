import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  ARTIFACT_LIVE_DEDUP_CAPACITY,
  ARTIFACT_MAX_REQUEST_REPLAY_MS,
  ArtifactFileSync,
  type ArtifactWriteOutcome,
  type ArtifactWriteRequest,
} from "./artifactFileSync";
import {
  bytesToBase64,
  diskChangeAction,
  DocxFileSync,
  type DocxFileSyncState,
  type DocxWriteOutcome,
  sha256Hex,
} from "./docxFileSync";

const bytes = (...values: number[]) => Uint8Array.from(values);

/** A file on disk plus an editor whose document is whatever was last loaded or typed. */
async function harness(initial: Uint8Array) {
  const disk = { bytes: initial };
  const editor = { bytes: initial };
  const loads: Uint8Array[] = [];
  const writes: Uint8Array[] = [];
  const states: DocxFileSyncState[] = [];
  const sync = new DocxFileSync(
    {
      serialize: async () => editor.bytes,
      load: (next) => {
        editor.bytes = next;
        loads.push(next);
      },
      // The server's stale-write check, reduced to its rule.
      write: async (next, expectedSha256): Promise<DocxWriteOutcome> => {
        if ((await sha256Hex(disk.bytes)) !== expectedSha256) return "stale";
        disk.bytes = next;
        writes.push(next);
        return "saved";
      },
      readDisk: async () => disk.bytes,
      onStateChange: (state) => states.push(state),
    },
    await sha256Hex(initial),
    100,
  );
  const type = (next: Uint8Array) => {
    editor.bytes = next;
    sync.edited();
  };
  return { disk, editor, loads, writes, states, sync, type };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("diskChangeAction", () => {
  it("ignores bytes it already has, reloads a clean editor, and asks before dropping edits", () => {
    expect(diskChangeAction({ diskSha256: "a", baseSha256: "a", dirty: true })).toBe("ignore");
    expect(diskChangeAction({ diskSha256: null, baseSha256: "a", dirty: false })).toBe("ignore");
    expect(diskChangeAction({ diskSha256: "b", baseSha256: "a", dirty: false })).toBe("reload");
    expect(diskChangeAction({ diskSha256: "b", baseSha256: "a", dirty: true })).toBe("ask");
  });
});

describe("DocxFileSync", () => {
  it("publishes the clean state after an ordinary save and protects typing during a restore", async () => {
    const { disk, editor, loads, states, sync, type } = await harness(bytes(1));
    type(bytes(2));
    await sync.flush();
    expect(states.at(-1)).toEqual({ conflict: false, saveFailed: false });
    const version = sync.editorVersion;
    disk.bytes = bytes(3);
    const loading = sync.reloadFromDisk(version);
    type(bytes(4));
    await loading;
    expect(loads).toEqual([]);
    expect(editor.bytes).toEqual(bytes(4));
    expect(sync.dirty).toBe(true);
    expect(sync.conflictDisk?.bytes).toEqual(bytes(3));
  });

  it("saves a burst of typing once, after the pause", async () => {
    const { disk, writes, type } = await harness(bytes(1));
    type(bytes(1, 2));
    type(bytes(1, 2, 3));
    await vi.advanceTimersByTimeAsync(99);
    expect(writes).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    // Hashing is real async work, so the write lands a little after the timer.
    await vi.waitFor(() => expect(writes).toEqual([bytes(1, 2, 3)]));
    expect(disk.bytes).toEqual(bytes(1, 2, 3));
  });

  it("does not reload for the revision its own save produced", async () => {
    const { loads, sync, type } = await harness(bytes(1));
    type(bytes(1, 2));
    await vi.advanceTimersByTimeAsync(100);
    await vi.waitFor(() => expect(sync.dirty).toBe(false));
    await sync.diskChanged();
    expect(loads).toHaveLength(0);
    expect(sync.dirty).toBe(false);
  });

  it("reloads a clean editor when the assistant rewrites the file", async () => {
    const { disk, editor, loads, states, sync } = await harness(bytes(1));
    disk.bytes = bytes(7, 7);
    await sync.diskChanged();
    expect(loads).toEqual([bytes(7, 7)]);
    expect(editor.bytes).toEqual(bytes(7, 7));
    expect(states.some((state) => state.conflict)).toBe(false);
  });

  it("asks before replacing unsaved edits, and Reload takes the file on disk", async () => {
    const { disk, editor, writes, states, sync, type } = await harness(bytes(1));
    type(bytes(1, 2));
    disk.bytes = bytes(7, 7);
    await sync.diskChanged();
    expect(states.at(-1)).toEqual({ conflict: true, saveFailed: false });
    // Autosave waits while the choice is open.
    await vi.advanceTimersByTimeAsync(500);
    expect(writes).toHaveLength(0);

    sync.reload();
    expect(editor.bytes).toEqual(bytes(7, 7));
    expect(sync.dirty).toBe(false);
    expect(states.at(-1)).toEqual({ conflict: false, saveFailed: false });
    expect(disk.bytes).toEqual(bytes(7, 7));
  });

  it("Keep mine writes the edits over the newer file", async () => {
    const { disk, loads, sync, type } = await harness(bytes(1));
    type(bytes(1, 2));
    disk.bytes = bytes(7, 7);
    await sync.diskChanged();
    await sync.keepMine();
    expect(disk.bytes).toEqual(bytes(1, 2));
    expect(loads).toHaveLength(0);
    expect(sync.dirty).toBe(false);
  });

  it("turns a stale save into the same choice instead of overwriting the agent's edit", async () => {
    const { disk, writes, states, type } = await harness(bytes(1));
    type(bytes(1, 2));
    // The agent writes before the editor's revision update arrives.
    disk.bytes = bytes(7, 7);
    await vi.advanceTimersByTimeAsync(100);
    await vi.waitFor(() => expect(states.at(-1)).toEqual({ conflict: true, saveFailed: false }));
    expect(writes).toHaveLength(0);
    expect(disk.bytes).toEqual(bytes(7, 7));
  });

  it("flush saves pending edits without waiting for the pause", async () => {
    const { disk, sync, type } = await harness(bytes(1));
    type(bytes(1, 5));
    await sync.flush();
    expect(disk.bytes).toEqual(bytes(1, 5));
  });
});

it("encodes bytes as base64 the way the server decodes them", () => {
  const large = Uint8Array.from({ length: 70_000 }, (_, index) => index % 256);
  expect(bytesToBase64(bytes(0, 255, 128))).toBe("AP+A");
  expect(atob(bytesToBase64(large)).length).toBe(large.length);
});

describe("ArtifactFileSync (W2a C4/C6 & §5.5)", () => {
  it("re-checks dirty AFTER async serialize(): renewed typing during serialization reports 'dirty', never 'clean'", async () => {
    const initial: Uint8Array = bytes(1);
    const disk: { bytes: Uint8Array } = { bytes: initial };
    const editor: { bytes: Uint8Array } = { bytes: initial };
    let resolveSerialize!: (value: Uint8Array | null) => void;
    const serializeStarted = new Promise<void>((resolve) => {
      // resolved when serialize starts
      void resolve;
    });
    void serializeStarted;
    let serializeHook: (() => void) | undefined;

    const sync = new ArtifactFileSync(
      {
        serialize: () =>
          new Promise<Uint8Array | null>((resolve) => {
            resolveSerialize = resolve;
            serializeHook?.();
          }),
        load: (next) => {
          editor.bytes = next;
        },
        write: async (req) => {
          disk.bytes = req.bytes;
          return { status: "saved", resultSha256: await sha256Hex(req.bytes) };
        },
        readDisk: async () => disk.bytes,
        onStateChange: () => {},
      },
      await sha256Hex(initial),
      100,
    );

    editor.bytes = bytes(1, 2);
    sync.edited();

    const serializeBegan = new Promise<void>((resolve) => {
      serializeHook = resolve;
    });
    const flushPromise = sync.flush();
    await serializeBegan;
    const alsoFlushing = sync.flush();

    // Renewed typing arrives WHILE serialize() is held open!
    editor.bytes = bytes(1, 2, 3);
    sync.edited();

    resolveSerialize(bytes(1, 2));
    const flushResult = await flushPromise;
    expect(flushResult.status).toBe("dirty");
    expect((await alsoFlushing).status).toBe("dirty");
    expect(sync.dirty).toBe(true);
    sync.dispose();
  });

  it("reports 'failed' when serialize() returns null instead of silently resolving clean", async () => {
    const initial = bytes(1);
    const states: DocxFileSyncState[] = [];
    const sync = new ArtifactFileSync(
      {
        serialize: async () => null,
        load: () => {},
        write: async () => ({ status: "saved" }),
        readDisk: async () => initial,
        onStateChange: (state) => states.push(state),
      },
      await sha256Hex(initial),
      100,
    );

    sync.edited();
    const res = await sync.flush();
    expect(res.status).toBe("failed");
    expect(res.diskSha256).toBeNull();
    expect(states.at(-1)?.saveFailed).toBe(true);
    sync.dispose();
  });

  it("attaches requestId to every write, replays within 10 minutes on lost ACK, and refuses replay after 10 minutes", async () => {
    const initial: Uint8Array = bytes(1);
    const disk: { bytes: Uint8Array } = { bytes: initial };
    const editor: { bytes: Uint8Array } = { bytes: bytes(1, 2) };
    let now = 1_000_000;
    let idSeq = 0;
    const sentRequests: ArtifactWriteRequest[] = [];
    const nextOutcome: ArtifactWriteOutcome = { status: "failed" };

    const sync = new ArtifactFileSync(
      {
        serialize: async () => editor.bytes,
        load: (next) => {
          editor.bytes = next;
        },
        write: async (req) => {
          sentRequests.push(req);
          return nextOutcome;
        },
        readDisk: async () => disk.bytes,
        onStateChange: () => {},
        now: () => now,
        createId: () => `id-${++idSeq}`,
      },
      await sha256Hex(initial),
      100,
    );

    sync.edited();
    // First send fails (e.g. lost ACK)
    const r1 = await sync.flush();
    expect(r1.status).toBe("failed");
    expect(sentRequests).toHaveLength(1);
    const firstReqId = sentRequests[0]!.requestId;

    // Retry 5 minutes later -> reuses the EXACT same requestId!
    now += 5 * 60 * 1000;
    const r2 = await sync.flush();
    expect(r2.status).toBe("failed");
    expect(sentRequests).toHaveLength(2);
    expect(sentRequests[1]!.requestId).toBe(firstReqId);

    // Retry past 10 minutes (> ARTIFACT_MAX_REQUEST_REPLAY_MS) -> MUST NOT replay old requestId!
    now += ARTIFACT_MAX_REQUEST_REPLAY_MS + 1;
    const r3 = await sync.flush();
    expect(r3.status).toBe("failed");
    expect(sentRequests).toHaveLength(2); // did NOT send a replay!
    expect((await sync.flush()).status).toBe("failed");
    expect(sentRequests).toHaveLength(2);
    sync.dispose();
  });

  it("handles already_committed when disk moved to restored H0 by reloading clean editor with fresh editorInstanceId", async () => {
    const h0Bytes: Uint8Array = bytes(10);
    const h1Bytes: Uint8Array = bytes(20);
    const h0 = await sha256Hex(h0Bytes);
    const h1 = await sha256Hex(h1Bytes);
    const disk: { bytes: Uint8Array } = { bytes: h0Bytes }; // user restored H0 on disk
    const editor: { bytes: Uint8Array } = { bytes: h1Bytes };
    const loads: Uint8Array[] = [];

    const sync = new ArtifactFileSync(
      {
        serialize: async () => editor.bytes,
        load: (next) => {
          editor.bytes = next;
          loads.push(next);
        },
        write: async () => ({
          status: "already_committed",
          resultSha256: h1,
          currentSha256: h0,
        }),
        readDisk: async () => disk.bytes,
        onStateChange: () => {},
      },
      h0,
      100,
    );

    const originalInstanceId = sync.editorInstanceId;
    sync.edited();
    const res = await sync.flush();
    expect(res.status).toBe("clean");
    expect(loads).toEqual([h0Bytes]);
    expect(editor.bytes).toEqual(h0Bytes);
    expect(sync.baseSha256).toBe(h0);
    expect(sync.editorInstanceId).not.toBe(originalInstanceId);
    sync.dispose();
  });

  it("ignores a delayed disk read from before the latest autosave", async () => {
    const pending = Promise.withResolvers<Uint8Array>();
    const load = vi.fn();
    const sync = new ArtifactFileSync(
      {
        serialize: async () => bytes(2),
        load,
        write: async () => ({ status: "saved" }),
        readDisk: () => pending.promise,
        onStateChange: () => {},
      },
      await sha256Hex(bytes(1)),
    );
    const checking = sync.diskChanged();
    sync.edited();
    await sync.flush();
    pending.resolve(bytes(1));
    await checking;
    expect(load).not.toHaveBeenCalled();
    expect(sync.baseSha256).toBe(await sha256Hex(bytes(2)));
    sync.dispose();
  });

  it("keeps a live mutation out of an earlier save and drains it on close", async () => {
    const gate = Promise.withResolvers<void>();
    const writes: ArtifactWriteRequest[] = [];
    let buffer = bytes(1);
    const sync = new ArtifactFileSync(
      {
        serialize: async () => {
          await gate.promise;
          return buffer;
        },
        load: () => undefined,
        write: async (request) => {
          writes.push(request);
          return { status: "saved" };
        },
        readDisk: async () => bytes(0),
        onStateChange: () => undefined,
      },
      await sha256Hex(bytes(0)),
    );
    sync.edited();
    const saving = sync.flush();
    const applying = sync.executeLiveRequest("next", () => {
      buffer = bytes(2);
    });
    const closing = sync.flushForClose();
    gate.resolve();
    expect((await saving).status).toBe("dirty");
    await applying;
    expect((await closing).status).toBe("clean");
    expect(writes.map(({ bytes, liveRequestIds }) => [bytes, liveRequestIds])).toEqual([
      [bytes(1), []],
      [bytes(2), ["next"]],
    ]);
    sync.dispose();
  });

  it("shares concurrent live requests and clears dedup proof when the buffer reloads", async () => {
    const { sync, disk } = await harness(bytes(1));
    const pending = Promise.withResolvers<number>();
    const apply = vi.fn(() => pending.promise);
    const first = sync.executeLiveRequest("concurrent", apply);
    const second = sync.executeLiveRequest("concurrent", apply);
    expect((await sync.flush()).status).toBe("dirty");
    pending.resolve(42);
    expect(await first).toMatchObject({ result: 42, deduplicated: false });
    expect(await second).toMatchObject({ result: 42, deduplicated: true });
    expect(apply).toHaveBeenCalledTimes(1);
    await sync.flush();
    disk.bytes = bytes(2);
    await sync.diskChanged();
    expect(sync.lookupLiveRequest("concurrent")).toEqual({ found: false });
    sync.dispose();
  });

  it("maintains 64-entry live-request dedup memory, attaches liveRequestIds on first save, and regenerates editorInstanceId on reload", async () => {
    const initial: Uint8Array = bytes(1);
    const disk: { bytes: Uint8Array } = { bytes: initial };
    let editorBytes: Uint8Array = initial;
    const sentLiveIds: ReadonlyArray<string>[] = [];

    const sync = new ArtifactFileSync(
      {
        serialize: async () => editorBytes,
        load: (next) => {
          editorBytes = next;
        },
        write: async (req) => {
          sentLiveIds.push(req.liveRequestIds);
          disk.bytes = req.bytes;
          return { status: "saved", resultSha256: await sha256Hex(req.bytes) };
        },
        readDisk: async () => disk.bytes,
        onStateChange: () => {},
      },
      await sha256Hex(initial),
      100,
    );

    const instance1 = sync.editorInstanceId;
    let applyCount = 0;
    const first = await sync.executeLiveRequest("live-1", () => {
      applyCount += 1;
      editorBytes = bytes(1, 9);
      return { ok: true };
    });
    expect(first.deduplicated).toBe(false);
    expect(applyCount).toBe(1);

    // Repeating same requestId returns recorded result WITHOUT re-applying!
    const dup = await sync.executeLiveRequest("live-1", () => {
      applyCount += 1;
      return { ok: false };
    });
    expect(dup.deduplicated).toBe(true);
    expect(dup.result).toEqual({ ok: true });
    expect(applyCount).toBe(1);
    expect(sync.lookupLiveRequest("live-1")).toMatchObject({
      found: true,
      outcome: "applied",
      editorVersion: first.editorVersion,
    });

    // First save attaches liveRequestIds: ["live-1"]; second save clears it!
    const flush1 = await sync.flush();
    expect(flush1.status).toBe("clean");
    expect(sentLiveIds).toEqual([["live-1"]]);
    expect(sync.pendingLiveRequestIds).toEqual([]);

    // Fill 64 more live requests -> evicts `live-1` beyond 64-entry capacity!
    for (let i = 2; i <= ARTIFACT_LIVE_DEDUP_CAPACITY + 1; i += 1) {
      await sync.executeLiveRequest(`live-${i}`, () => i);
    }
    expect(sync.lookupLiveRequest("live-1")).toEqual({ found: false });
    expect(sync.lookupLiveRequest(`live-${ARTIFACT_LIVE_DEDUP_CAPACITY + 1}`).found).toBe(true);

    // Reload regenerates editorInstanceId!
    disk.bytes = bytes(9, 9);
    await sync.flush();
    disk.bytes = bytes(8, 8);
    await sync.diskChanged();
    expect(sync.editorInstanceId).not.toBe(instance1);
    sync.dispose();
  });
});
