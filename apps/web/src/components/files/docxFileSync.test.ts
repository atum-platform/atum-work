import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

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
