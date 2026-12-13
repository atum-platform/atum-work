/**
 * Framework-free artifact file sync for Work editors (§5.4 C4/C6, §5.5): single-flight hash-bound
 * autosave, typed post-serialize flush, 10-min requestId replay cap, and 64-entry live dedup table.
 */

/** What the editor does when the file on disk may have changed. */
export type DiskChangeAction = "ignore" | "reload" | "ask";

/**
 * Our own saves come back as file revisions too; their bytes match the base, so they are ignored.
 * A changed file reloads a clean editor and asks before it touches unsaved edits.
 */
export function diskChangeAction(input: {
  readonly diskSha256: string | null;
  readonly baseSha256: string;
  readonly dirty: boolean;
}): DiskChangeAction {
  if (input.diskSha256 === null || input.diskSha256 === input.baseSha256) return "ignore";
  return input.dirty ? "ask" : "reload";
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  // String.fromCharCode takes its bytes as arguments, so large files go through in chunks.
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

export const ARTIFACT_AUTOSAVE_DELAY_MS = 800;
export const ARTIFACT_MAX_REQUEST_REPLAY_MS = 10 * 60 * 1000;
export const ARTIFACT_LIVE_DEDUP_CAPACITY = 64;

export type ArtifactFlushStatus = "clean" | "dirty" | "conflict" | "failed";

export interface ArtifactFlushResult {
  readonly status: ArtifactFlushStatus;
  readonly diskSha256: string | null;
  readonly editorVersion: number;
}

export interface ArtifactWriteRequest {
  readonly bytes: Uint8Array;
  readonly baseSha256: string;
  readonly requestId: string;
  readonly liveRequestIds: ReadonlyArray<string>;
}

export type ArtifactWriteOutcome =
  | { readonly status: "saved"; readonly resultSha256?: string | undefined }
  | {
      readonly status: "already_committed";
      readonly resultSha256: string;
      readonly currentSha256: string | null;
    }
  | { readonly status: "stale"; readonly currentSha256?: string | null | undefined }
  | { readonly status: "failed" };

export interface ArtifactFileSyncState {
  /** The file changed under unsaved edits; autosave waits for reload or keep. */
  readonly conflict: boolean;
  readonly saveFailed: boolean;
}

export interface ArtifactAdoptEvent {
  readonly sha256: string;
  /** The version the editor held before it loaded these bytes. */
  readonly previousSha256: string;
  readonly cause: "disk" | "choice";
}

export interface ArtifactLiveDedupRecord {
  readonly requestId: string;
  readonly outcome: "applied" | "not_applied";
  readonly editorVersion: number;
  readonly result?: unknown;
}

export type ArtifactLiveDedupLookup =
  | { readonly found: false }
  | {
      readonly found: true;
      readonly outcome: "applied" | "not_applied";
      readonly editorVersion: number;
      readonly result?: unknown;
    };

export interface ArtifactFileSyncPorts {
  /** The editor's current document as bytes; null when it cannot serialize. */
  readonly serialize: () => Promise<Uint8Array | null>;
  /** Replaces the editor's document. */
  readonly load: (bytes: Uint8Array) => void;
  /** Writes bytes guarded by `baseSha256`, durable `requestId`, and `liveRequestIds`. */
  readonly write: (request: ArtifactWriteRequest) => Promise<ArtifactWriteOutcome>;
  readonly readDisk: () => Promise<Uint8Array>;
  readonly onStateChange: (state: ArtifactFileSyncState) => void;
  /**
   * The editor loaded bytes from disk: `disk` when a clean editor followed somebody else's change,
   * `choice` when the person asked for it (take the newer file, restore a version).
   */
  readonly onAdopt?: ((event: ArtifactAdoptEvent) => void) | undefined;
  readonly now?: (() => number) | undefined;
  readonly createId?: (() => string) | undefined;
}

interface PendingWriteAttempt {
  readonly requestId: string;
  readonly firstSentAt: number;
  readonly baseSha256: string;
  readonly edits: number;
}

const defaultCreateId = (): string =>
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? // @effect-diagnostics-next-line cryptoRandomUUID:off -- Framework-free browser sync module without Effect runtime.
      crypto.randomUUID()
    : `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

export class ArtifactFileSync {
  #ports: ArtifactFileSyncPorts;
  #delayMs: number;
  #baseSha256: string;
  #editorInstanceId: string;
  #editorVersion = 0;
  #edits = 0;
  #savedEdits = 0;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #saving: Promise<void> | null = null;
  #conflict: { readonly bytes: Uint8Array; readonly sha256: string } | null = null;
  #saveFailed = false;
  #disposed = false;
  #pendingWrite: PendingWriteAttempt | null = null;
  #unpersistedLiveRequestIds: string[] = [];
  #applying = new Map<string, Promise<ArtifactLiveDedupRecord>>();
  #liveDedup = new Map<string, ArtifactLiveDedupRecord>();

  constructor(
    ports: ArtifactFileSyncPorts,
    baseSha256: string,
    delayMs = ARTIFACT_AUTOSAVE_DELAY_MS,
  ) {
    this.#ports = ports;
    this.#baseSha256 = baseSha256;
    this.#delayMs = delayMs;
    this.#editorInstanceId = this.#newId();
  }

  get dirty(): boolean {
    return this.#edits !== this.#savedEdits;
  }

  get baseSha256(): string {
    return this.#baseSha256;
  }

  get editorInstanceId(): string {
    return this.#editorInstanceId;
  }

  get editorVersion(): number {
    return this.#editorVersion;
  }

  get hasConflict(): boolean {
    return this.#conflict !== null;
  }

  /** The newer file on disk while a conflict waits for the person's choice. */
  get conflictDisk(): { readonly bytes: Uint8Array; readonly sha256: string } | null {
    return this.#conflict;
  }

  get saveFailed(): boolean {
    return this.#saveFailed;
  }

  get pendingLiveRequestIds(): ReadonlyArray<string> {
    return [...this.#unpersistedLiveRequestIds];
  }

  /** Resume an unsaved buffer after a tab switch, preserving the ids its bytes contain. */
  resumeDraft(liveRequestIds: ReadonlyArray<string>): void {
    this.#unpersistedLiveRequestIds = [...liveRequestIds];
    this.edited();
  }

  /** Wait for accepted live work before tearing down a worker-backed editor. */
  async flushForClose(): Promise<ArtifactFlushResult> {
    await Promise.allSettled(this.#applying.values());
    if (this.#saving) await this.#saving;
    return this.flush();
  }

  /** The person changed the document; saves after a pause in typing. */
  edited(): void {
    this.#edits += 1;
    this.#editorVersion += 1;
    this.#schedule();
  }

  /**
   * Executes a broker live edit with 64-entry requestId deduplication (§5.5).
   * Repeated requestIds return the recorded result without re-applying.
   */
  async executeLiveRequest<T>(
    requestId: string,
    apply: () => Promise<T> | T,
    mode: "applied" | "staged" | "accept" = "applied",
  ): Promise<{
    readonly deduplicated: boolean;
    readonly editorVersion: number;
    readonly result: T;
  }> {
    const existing = this.#liveDedup.get(requestId);
    // Acceptance is a local decision on a previously staged request. Run it through
    // the same save barrier, keeping the original broker response for replay.
    if (existing !== undefined && mode !== "accept") {
      return {
        deduplicated: true,
        editorVersion: existing.editorVersion,
        result: existing.result as T,
      };
    }
    const pending = this.#applying.get(requestId);
    if (pending) {
      const recorded = await pending;
      return {
        deduplicated: true,
        editorVersion: recorded.editorVersion,
        result: recorded.result as T,
      };
    }
    const instance = this.#editorInstanceId;
    const task = Promise.resolve().then(async () => {
      // A save already captured its live ids. Never let a later edit into those bytes.
      if (this.#saving) await this.#saving;
      const result = await apply();
      if (this.#editorInstanceId !== instance) throw new Error("Editor reloaded during live edit");
      // A Sheets proposal lives only in the worker. A save cannot prove its cells
      // were written until the user accepts it.
      if (mode !== "staged") {
        this.#edits += 1;
        this.#unpersistedLiveRequestIds.push(requestId);
        this.#schedule();
      }
      this.#editorVersion += 1;
      const record: ArtifactLiveDedupRecord = {
        requestId,
        outcome: "applied",
        editorVersion: this.#editorVersion,
        result,
      };
      if (mode !== "accept") this.#recordLiveDedup(record);
      return record;
    });
    this.#applying.set(requestId, task);
    try {
      const record = await task;
      return {
        deduplicated: false,
        editorVersion: record.editorVersion,
        result: record.result as T,
      };
    } finally {
      if (this.#applying.get(requestId) === task) this.#applying.delete(requestId);
      // A refused mutation can outlast and consume a pending manual autosave timer.
      if (this.dirty && !this.#timer && !this.#saveFailed) this.#schedule();
    }
  }

  /** Records an explicit `not_applied` decision (e.g. stale target) in the 64-entry dedup table. */
  recordLiveRequestNotApplied(requestId: string): void {
    if (this.#liveDedup.has(requestId)) return;
    this.#recordLiveDedup({
      requestId,
      outcome: "not_applied",
      editorVersion: this.#editorVersion,
    });
  }

  /** Queries the 64-entry live-request deduplication memory for Tier 2 reconciliation (§5.5). */
  lookupLiveRequest(requestId: string): ArtifactLiveDedupLookup {
    const record = this.#liveDedup.get(requestId);
    if (record === undefined) return { found: false };
    return {
      found: true,
      outcome: record.outcome,
      editorVersion: record.editorVersion,
      ...(record.result === undefined ? {} : { result: record.result }),
    };
  }

  /** The file's revision moved; decides between ignoring, reloading and asking. */
  async diskChanged(): Promise<void> {
    if (this.#saving) await this.#saving;
    if (this.#disposed) return;
    const base = this.#baseSha256;
    const instance = this.#editorInstanceId;
    const bytes = await this.#ports.readDisk().catch(() => null);
    if (bytes === null || this.#disposed) return;
    const diskSha256 = await sha256Hex(bytes);
    if (this.#saving || this.#baseSha256 !== base || this.#editorInstanceId !== instance) return;
    const action = diskChangeAction({
      diskSha256,
      baseSha256: this.#baseSha256,
      dirty: this.dirty || this.#applying.size > 0,
    });
    if (action === "reload") this.#adopt(bytes, diskSha256, "disk");
    else if (action === "ask") this.#ask(bytes, diskSha256);
  }

  /** Conflict choice: take the file as it is on disk and drop the unsaved edits. */
  reload(): void {
    const conflict = this.#conflict;
    if (!conflict) return;
    this.#adopt(conflict.bytes, conflict.sha256, "choice");
  }

  /** Loads the file as it is on disk now, dropping unsaved edits (after a version restore). */
  async reloadFromDisk(version = this.#editorVersion): Promise<void> {
    const instance = this.#editorInstanceId;
    if (this.#saving) await this.#saving;
    if (this.#disposed) return;
    const bytes = await this.#ports.readDisk();
    const hash = await sha256Hex(bytes);
    if (this.#disposed || instance !== this.#editorInstanceId) return;
    if (this.#saving || this.#applying.size > 0 || version !== this.#editorVersion) {
      // The choice predates these keystrokes. Apply the normal dirty-editor rule instead.
      await this.diskChanged();
      return;
    }
    this.#adopt(bytes, hash, "choice");
  }

  /** Conflict choice: write the editor's document over the newer file. */
  async keepMine(): Promise<ArtifactFlushResult> {
    const conflict = this.#conflict;
    if (!conflict) {
      return this.flush();
    }
    this.#baseSha256 = conflict.sha256;
    this.#conflict = null;
    this.#pendingWrite = null;
    this.#emit();
    return this.flush();
  }

  /**
   * Saves pending edits now and returns a typed outcome (C4).
   * Re-checks `dirty` AFTER async `serialize()` and `write()` complete so renewed typing during
   * serialization ALWAYS reports `'dirty'`, never `'clean'`.
   */
  async flush(): Promise<ArtifactFlushResult> {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    const editsAtFlush = this.#edits;
    if (this.#saving) await this.#saving;
    if (this.#applying.size > 0 || this.#edits !== editsAtFlush) {
      return { status: "dirty", diskSha256: this.#baseSha256, editorVersion: this.#editorVersion };
    }
    if (this.#conflict !== null) {
      return {
        status: "conflict",
        diskSha256: this.#conflict.sha256,
        editorVersion: this.#editorVersion,
      };
    }
    if (this.dirty) {
      await this.#save();
    }
    const postConflict = this.#getConflict();
    if (postConflict !== null) {
      return {
        status: "conflict",
        diskSha256: postConflict.sha256,
        editorVersion: this.#editorVersion,
      };
    }
    if (this.#saveFailed) {
      return {
        status: "failed",
        diskSha256: null,
        editorVersion: this.#editorVersion,
      };
    }
    // C4: Post-serialize / post-write dirty check!
    if (this.dirty || this.#applying.size > 0) {
      return {
        status: "dirty",
        diskSha256: this.#baseSha256,
        editorVersion: this.#editorVersion,
      };
    }
    return {
      status: "clean",
      diskSha256: this.#baseSha256,
      editorVersion: this.#editorVersion,
    };
  }

  dispose(): void {
    this.#disposed = true;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
  }

  #getConflict(): { readonly bytes: Uint8Array; readonly sha256: string } | null {
    return this.#conflict;
  }

  #now(): number {
    return this.#ports.now ? this.#ports.now() : Date.now();
  }

  #newId(): string {
    return this.#ports.createId ? this.#ports.createId() : defaultCreateId();
  }

  #recordLiveDedup(record: ArtifactLiveDedupRecord): void {
    this.#liveDedup.delete(record.requestId);
    this.#liveDedup.set(record.requestId, record);
    while (this.#liveDedup.size > ARTIFACT_LIVE_DEDUP_CAPACITY) {
      const oldest = this.#liveDedup.keys().next().value;
      if (oldest === undefined) break;
      this.#liveDedup.delete(oldest);
    }
  }

  #schedule() {
    if (this.#disposed || this.#conflict) return;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#timer = null;
      void this.#save();
    }, this.#delayMs);
  }

  #save(): Promise<void> {
    if (this.#saving) return this.#saving;
    const run = this.#runSave().finally(() => {
      this.#saving = null;
    });
    this.#saving = run;
    return run;
  }

  #allocateRequestId(edits: number): string | null {
    const now = this.#now();
    const pending = this.#pendingWrite;
    if (pending !== null && pending.baseSha256 === this.#baseSha256 && pending.edits === edits) {
      // C6: Never replay a requestId older than 10 minutes after first sending it.
      if (now - pending.firstSentAt > ARTIFACT_MAX_REQUEST_REPLAY_MS) {
        return null;
      }
      return pending.requestId;
    }
    const requestId = this.#newId();
    this.#pendingWrite = {
      requestId,
      firstSentAt: now,
      baseSha256: this.#baseSha256,
      edits,
    };
    return requestId;
  }

  async #runSave(): Promise<void> {
    if (this.#conflict || !this.dirty || this.#applying.size > 0) return;
    const editsAtStart = this.#edits;
    const includedLiveIds = [...this.#unpersistedLiveRequestIds];
    const bytes = await this.#ports.serialize().catch(() => null);
    if (bytes === null) {
      this.#setSaveFailed(true);
      return;
    }
    const sha256 = await sha256Hex(bytes);
    const requestId = this.#allocateRequestId(editsAtStart);
    if (requestId === null) {
      // Replay window (>10 min) expired: report failed and let disk check/conflict rule decide.
      this.#setSaveFailed(true);
      const disk = await this.#ports.readDisk().catch(() => null);
      if (disk !== null) {
        const diskSha = await sha256Hex(disk);
        if (diskSha !== this.#baseSha256) {
          this.#ask(disk, diskSha);
        }
      }
      return;
    }

    const outcome = await this.#ports
      .write({
        bytes,
        baseSha256: this.#baseSha256,
        requestId,
        liveRequestIds: includedLiveIds,
      })
      .catch((): ArtifactWriteOutcome => ({ status: "failed" }));

    if (outcome.status === "saved") {
      this.#pendingWrite = null;
      this.#clearPersistedLiveIds(includedLiveIds);
      this.#baseSha256 = outcome.resultSha256 ?? sha256;
      this.#savedEdits = editsAtStart;
      this.#saveFailed = false;
      this.#emit();
      // Edits made during serialize() or write() keep `this.dirty === true` and schedule next save.
      if (this.dirty) this.#schedule();
      return;
    }

    if (outcome.status === "already_committed") {
      this.#pendingWrite = null;
      this.#clearPersistedLiveIds(includedLiveIds);
      this.#baseSha256 = outcome.resultSha256;
      this.#savedEdits = editsAtStart;
      this.#saveFailed = false;
      this.#emit();
      // C6: If disk moved since this write (e.g., user restored H0), run external-change rule!
      if (outcome.currentSha256 !== outcome.resultSha256) {
        const disk = await this.#ports.readDisk().catch(() => null);
        if (disk !== null) {
          const diskSha = await sha256Hex(disk);
          const action = diskChangeAction({
            diskSha256: diskSha,
            baseSha256: this.#baseSha256,
            dirty: this.dirty,
          });
          if (action === "reload") this.#adopt(disk, diskSha, "disk");
          else if (action === "ask") this.#ask(disk, diskSha);
        } else {
          this.#setSaveFailed(true);
        }
      } else if (this.dirty) {
        this.#schedule();
      }
      return;
    }

    if (outcome.status === "stale") {
      this.#pendingWrite = null;
      const disk = await this.#ports.readDisk().catch(() => null);
      if (disk) this.#ask(disk, await sha256Hex(disk));
      else this.#setSaveFailed(true);
      return;
    }

    // `failed` (e.g. dropped ACK / network error): keep `#pendingWrite` so a retry within 10 min
    // reuses the exact same `requestId`.
    this.#setSaveFailed(true);
  }

  #clearPersistedLiveIds(persisted: ReadonlyArray<string>): void {
    if (persisted.length === 0) return;
    const set = new Set(persisted);
    this.#unpersistedLiveRequestIds = this.#unpersistedLiveRequestIds.filter((id) => !set.has(id));
  }

  #adopt(bytes: Uint8Array, sha256: string, cause: ArtifactAdoptEvent["cause"]) {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    const previousSha256 = this.#baseSha256;
    this.#ports.load(bytes);
    this.#baseSha256 = sha256;
    this.#savedEdits = this.#edits;
    this.#conflict = null;
    this.#saveFailed = false;
    this.#pendingWrite = null;
    this.#unpersistedLiveRequestIds = [];
    this.#liveDedup.clear();
    this.#applying.clear();
    // §5.5: Fresh editorInstanceId on every file load/reload so server distinguishes same buffer vs reload.
    this.#editorInstanceId = this.#newId();
    this.#emit();
    if (!this.#disposed) this.#ports.onAdopt?.({ sha256, previousSha256, cause });
  }

  #ask(bytes: Uint8Array, sha256: string) {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    this.#conflict = { bytes, sha256 };
    this.#emit();
  }

  #setSaveFailed(saveFailed: boolean) {
    if (this.#saveFailed === saveFailed) return;
    this.#saveFailed = saveFailed;
    this.#emit();
  }

  #emit() {
    if (this.#disposed) return;
    this.#ports.onStateChange({ conflict: this.#conflict !== null, saveFailed: this.#saveFailed });
  }
}
