/**
 * Keeps a .docx open in the Work editor and the file on disk in step: debounced, single-flight
 * autosave guarded by the hash of the bytes the editor started from, and a reload-or-keep choice
 * when something else (usually the assistant) rewrites the file under unsaved edits.
 *
 * Framework-free so the save and reconcile rules are tested without mounting the editor.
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

export type DocxWriteOutcome = "saved" | "stale" | "failed";

export interface DocxFileSyncPorts {
  /** The editor's current document as .docx bytes; null when it cannot serialize. */
  readonly serialize: () => Promise<Uint8Array | null>;
  /** Replaces the editor's document. */
  readonly load: (bytes: Uint8Array) => void;
  /** Writes only when the file on disk still hashes to `expectedSha256`. */
  readonly write: (bytes: Uint8Array, expectedSha256: string) => Promise<DocxWriteOutcome>;
  readonly readDisk: () => Promise<Uint8Array>;
  readonly onStateChange: (state: DocxFileSyncState) => void;
}

export interface DocxFileSyncState {
  /** The file changed under unsaved edits; autosave waits for reload or keep. */
  readonly conflict: boolean;
  readonly saveFailed: boolean;
}

export const DOCX_AUTOSAVE_DELAY_MS = 800;

export class DocxFileSync {
  #ports: DocxFileSyncPorts;
  #delayMs: number;
  #baseSha256: string;
  #edits = 0;
  #savedEdits = 0;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #saving: Promise<void> | null = null;
  #conflict: { readonly bytes: Uint8Array; readonly sha256: string } | null = null;
  #saveFailed = false;
  #disposed = false;

  constructor(ports: DocxFileSyncPorts, baseSha256: string, delayMs = DOCX_AUTOSAVE_DELAY_MS) {
    this.#ports = ports;
    this.#baseSha256 = baseSha256;
    this.#delayMs = delayMs;
  }

  get dirty(): boolean {
    return this.#edits !== this.#savedEdits;
  }

  /** The person changed the document; saves after a pause in typing. */
  edited(): void {
    this.#edits += 1;
    this.#schedule();
  }

  /** The file's revision moved; decides between ignoring, reloading and asking. */
  async diskChanged(): Promise<void> {
    // A save in flight changes the file too; judge the disk once it has landed.
    if (this.#saving) await this.#saving;
    if (this.#disposed) return;
    const bytes = await this.#ports.readDisk().catch(() => null);
    if (bytes === null || this.#disposed) return;
    const diskSha256 = await sha256Hex(bytes);
    const action = diskChangeAction({
      diskSha256,
      baseSha256: this.#baseSha256,
      dirty: this.dirty,
    });
    if (action === "reload") this.#adopt(bytes, diskSha256);
    else if (action === "ask") this.#ask(bytes, diskSha256);
  }

  /** Conflict choice: take the file as it is on disk and drop the unsaved edits. */
  reload(): void {
    const conflict = this.#conflict;
    if (!conflict) return;
    this.#adopt(conflict.bytes, conflict.sha256);
  }

  /** Conflict choice: write the editor's document over the newer file. */
  async keepMine(): Promise<void> {
    const conflict = this.#conflict;
    if (!conflict) return;
    this.#baseSha256 = conflict.sha256;
    this.#conflict = null;
    this.#emit();
    await this.flush();
  }

  /** Saves pending edits now, for example when the panel closes. */
  async flush(): Promise<void> {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    if (this.#saving) await this.#saving;
    if (this.dirty && !this.#conflict) await this.#save();
  }

  dispose(): void {
    this.#disposed = true;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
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
    // Single flight: a save requested while one runs waits for it, then saves what is new.
    if (this.#saving) return this.#saving.then(() => (this.dirty ? this.#save() : undefined));
    const run = this.#runSave().finally(() => {
      this.#saving = null;
    });
    this.#saving = run;
    return run;
  }

  async #runSave(): Promise<void> {
    if (this.#conflict || !this.dirty) return;
    const edits = this.#edits;
    const bytes = await this.#ports.serialize();
    if (bytes === null) return;
    const sha256 = await sha256Hex(bytes);
    const outcome = await this.#ports.write(bytes, this.#baseSha256);
    if (outcome === "saved") {
      this.#baseSha256 = sha256;
      this.#savedEdits = edits;
      this.#setSaveFailed(false);
      // Edits made while this save was writing go out in the next one.
      if (this.dirty) this.#schedule();
      return;
    }
    if (outcome === "stale") {
      const disk = await this.#ports.readDisk().catch(() => null);
      if (disk) this.#ask(disk, await sha256Hex(disk));
      else this.#setSaveFailed(true);
      return;
    }
    this.#setSaveFailed(true);
  }

  #adopt(bytes: Uint8Array, sha256: string) {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    this.#ports.load(bytes);
    this.#baseSha256 = sha256;
    this.#savedEdits = this.#edits;
    this.#conflict = null;
    this.#saveFailed = false;
    this.#emit();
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
