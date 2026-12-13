/**
 * Keeps a .docx open in the Work editor and the file on disk in step.
 * Powered by the generalized, framework-free `ArtifactFileSync` (§5.4, §5.5).
 */
import {
  type ArtifactAdoptEvent,
  ARTIFACT_AUTOSAVE_DELAY_MS,
  ArtifactFileSync,
  type ArtifactFileSyncState,
  type ArtifactFlushResult,
  type ArtifactLiveDedupLookup,
  type ArtifactWriteOutcome,
  type ArtifactWriteRequest,
  bytesToBase64,
  type DiskChangeAction,
  diskChangeAction,
  sha256Hex,
} from "./artifactFileSync";

export { bytesToBase64, diskChangeAction, sha256Hex };
export type { ArtifactAdoptEvent, ArtifactFlushResult, ArtifactWriteRequest, DiskChangeAction };

export type DocxWriteOutcome = "saved" | "stale" | "failed" | ArtifactWriteOutcome;

export interface DocxFileSyncPorts {
  /** The editor's current document as .docx bytes; null when it cannot serialize. */
  readonly serialize: () => Promise<Uint8Array | null>;
  /** Replaces the editor's document. */
  readonly load: (bytes: Uint8Array) => void;
  /**
   * Writes only when the file on disk still hashes to `expectedSha256`.
   * Receives `requestId` and `liveRequestIds` as optional 3rd/4th arguments for C6 / §5.5.
   */
  readonly write: (
    bytes: Uint8Array,
    expectedSha256: string,
    meta?: {
      readonly requestId: string;
      readonly liveRequestIds: ReadonlyArray<string>;
    },
  ) => Promise<DocxWriteOutcome>;
  readonly readDisk: () => Promise<Uint8Array>;
  readonly onStateChange: (state: DocxFileSyncState) => void;
  readonly onAdopt?: ((event: ArtifactAdoptEvent) => void) | undefined;
  readonly now?: (() => number) | undefined;
  readonly createId?: (() => string) | undefined;
}

export type DocxFileSyncState = ArtifactFileSyncState;

export const DOCX_AUTOSAVE_DELAY_MS = ARTIFACT_AUTOSAVE_DELAY_MS;

function normalizeWriteOutcome(outcome: DocxWriteOutcome): ArtifactWriteOutcome {
  if (typeof outcome === "string") {
    return { status: outcome };
  }
  return outcome;
}

export class DocxFileSync {
  readonly #sync: ArtifactFileSync;

  constructor(ports: DocxFileSyncPorts, baseSha256: string, delayMs = DOCX_AUTOSAVE_DELAY_MS) {
    this.#sync = new ArtifactFileSync(
      {
        serialize: ports.serialize,
        load: ports.load,
        write: async (request) =>
          normalizeWriteOutcome(
            await ports.write(request.bytes, request.baseSha256, {
              requestId: request.requestId,
              liveRequestIds: request.liveRequestIds,
            }),
          ),
        readDisk: ports.readDisk,
        onStateChange: ports.onStateChange,
        onAdopt: ports.onAdopt,
        now: ports.now,
        createId: ports.createId,
      },
      baseSha256,
      delayMs,
    );
  }

  get dirty(): boolean {
    return this.#sync.dirty;
  }

  get baseSha256(): string {
    return this.#sync.baseSha256;
  }

  get editorInstanceId(): string {
    return this.#sync.editorInstanceId;
  }

  get editorVersion(): number {
    return this.#sync.editorVersion;
  }

  edited(): void {
    this.#sync.edited();
  }

  executeLiveRequest<T>(
    requestId: string,
    apply: () => Promise<T> | T,
  ): Promise<{
    readonly deduplicated: boolean;
    readonly editorVersion: number;
    readonly result: T;
  }> {
    return this.#sync.executeLiveRequest(requestId, apply);
  }

  lookupLiveRequest(requestId: string): ArtifactLiveDedupLookup {
    return this.#sync.lookupLiveRequest(requestId);
  }

  diskChanged(): Promise<void> {
    return this.#sync.diskChanged();
  }

  get conflictDisk(): { readonly bytes: Uint8Array; readonly sha256: string } | null {
    return this.#sync.conflictDisk;
  }

  reload(): void {
    this.#sync.reload();
  }

  reloadFromDisk(version?: number): Promise<void> {
    return this.#sync.reloadFromDisk(version);
  }

  keepMine(): Promise<ArtifactFlushResult> {
    return this.#sync.keepMine();
  }

  flush(): Promise<ArtifactFlushResult> {
    return this.#sync.flush();
  }

  dispose(): void {
    this.#sync.dispose();
  }
}
