/**
 * Shared dispatch, target-binding, 64-id replay, flush-drain, and error-mapping core for
 * Work's BetterOffice studio live-edit handlers (Docs, Sheets, Slides).
 */
import type {
  WorkPanelBrokerLiveEditRequest,
  WorkPanelBrokerLiveEditResponse,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import type { ArtifactFileSync } from "../../components/files/artifactFileSync";

export type OfficeLiveSync = Pick<
  ArtifactFileSync,
  | "hasConflict"
  | "pendingLiveRequestIds"
  | "flush"
  | "baseSha256"
  | "editorVersion"
  | "executeLiveRequest"
  | "recordLiveRequestNotApplied"
  | "lookupLiveRequest"
>;

export class LiveRefusal extends Schema.TaggedError<LiveRefusal>()("LiveRefusal", {
  code: Schema.String,
}) {}
export const isLiveRefusal = Schema.is(LiveRefusal);

export type LivePayload = Record<string, unknown>;

export function asPayload(value: unknown): LivePayload {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as LivePayload)
    : {};
}

export function stringField(payload: LivePayload, key: string): string | undefined {
  const value = payload[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function liveStale(
  event: WorkPanelBrokerLiveEditRequest,
  reason: string,
  sync: OfficeLiveSync | null,
  mutating: ReadonlySet<string>,
): WorkPanelBrokerLiveEditResponse {
  if (sync !== null && mutating.has(event.operation)) {
    sync.recordLiveRequestNotApplied(event.requestId);
  }
  return {
    kind: "live_edit",
    requestId: event.requestId,
    status: "stale_target",
    reason,
    ...(sync === null ? {} : { editorVersion: sync.editorVersion, currentSha256: sync.baseSha256 }),
  };
}

export function liveFailed(
  event: WorkPanelBrokerLiveEditRequest,
  reason: string,
): WorkPanelBrokerLiveEditResponse {
  return { kind: "live_edit", requestId: event.requestId, status: "failed", reason };
}

export function liveApplied(
  event: WorkPanelBrokerLiveEditRequest,
  editorVersion: number,
  result: unknown,
): WorkPanelBrokerLiveEditResponse {
  return {
    kind: "live_edit",
    requestId: event.requestId,
    status: "applied",
    editorVersion,
    result: JSON.parse(JSON.stringify(result ?? null)) as never,
  };
}

export interface OfficeLiveDispatchContext<Api> {
  readonly api: () => Api | null;
  readonly sync: () => OfficeLiveSync | null;
  readonly relativePath: () => string;
  readonly selection: () => string | undefined;
  readonly isReadOnlyForApply: () => boolean;
}

export interface OfficeLiveDispatchSpec<Api> {
  readonly readOps: ReadonlySet<string>;
  readonly renderOps?: ReadonlySet<string> | undefined;
  readonly navOps: ReadonlySet<string>;
  readonly mutatingOps: ReadonlySet<string>;
  readonly bindVersionOnRead: boolean;
  readonly mapReadOnlyRefusal?: boolean | undefined;
  readonly isMutationSupported?: ((api: Api, operation: string) => boolean) | undefined;
  readonly runRead: (api: Api, payload: LivePayload) => Promise<unknown>;
  readonly runRender?: ((api: Api, payload: LivePayload) => Promise<unknown>) | undefined;
  readonly runNavigate: (api: Api, payload: LivePayload) => Promise<unknown>;
  readonly runMutate: (args: {
    readonly api: Api;
    readonly sync: OfficeLiveSync;
    readonly payload: LivePayload;
    readonly expectVersion: string;
    readonly checkTarget: () => void;
  }) => Promise<WorkPanelBrokerLiveEditResponse>;
}

/** Shared live_edit lifecycle: lookup -> bind -> read/render/nav -> flush-drain -> mutate. */
export async function runOfficeLiveEdit<Api>(
  context: OfficeLiveDispatchContext<Api>,
  event: WorkPanelBrokerLiveEditRequest,
  spec: OfficeLiveDispatchSpec<Api>,
): Promise<WorkPanelBrokerLiveEditResponse> {
  const sync = context.sync();
  const api = context.api();
  if (sync === null || api === null) {
    return liveStale(event, "editor_not_ready", null, spec.mutatingOps);
  }

  const remembered = sync.lookupLiveRequest(event.requestId);
  if (remembered.found) {
    return remembered.outcome === "applied"
      ? liveApplied(event, remembered.editorVersion, remembered.result)
      : liveStale(event, "not_applied", null, spec.mutatingOps);
  }

  const { operation } = event;
  if (
    !spec.readOps.has(operation) &&
    !spec.renderOps?.has(operation) &&
    !spec.navOps.has(operation) &&
    !spec.mutatingOps.has(operation)
  ) {
    return liveStale(event, "unsupported_operation", null, spec.mutatingOps);
  }

  if (event.relativePath !== context.relativePath()) {
    return liveStale(event, "path", sync, spec.mutatingOps);
  }
  if (event.baseSha256 !== sync.baseSha256) {
    return liveStale(event, "base", sync, spec.mutatingOps);
  }
  if (spec.bindVersionOnRead) {
    if (event.expectedVersion !== sync.editorVersion) {
      return liveStale(event, "version", sync, spec.mutatingOps);
    }
    if (event.selection !== undefined && event.selection !== context.selection()) {
      return liveStale(event, "selection", sync, spec.mutatingOps);
    }
  }
  if (spec.renderOps?.has(operation) && spec.runRender === undefined) {
    return liveStale(event, "unsupported", null, spec.mutatingOps);
  }

  const payload = asPayload(event.payload);
  try {
    if (spec.readOps.has(operation)) {
      const result = (await spec.runRead(api, payload)) as
        | { readonly ok?: boolean; readonly failure?: { readonly code: string } }
        | undefined;
      if (result !== undefined && "ok" in result && result.ok === false) {
        throw new LiveRefusal({ code: result.failure?.code ?? "invalid-step" });
      }
      return liveApplied(event, sync.editorVersion, result);
    }
    if (spec.renderOps?.has(operation) && spec.runRender !== undefined) {
      return liveApplied(event, sync.editorVersion, await spec.runRender(api, payload));
    }
    if (spec.navOps.has(operation)) {
      return liveApplied(event, sync.editorVersion, await spec.runNavigate(api, payload));
    }

    const checkTarget = () => {
      if (
        context.sync() !== sync ||
        context.api() !== api ||
        context.relativePath() !== event.relativePath
      )
        throw new LiveRefusal({ code: "path" });
      if (sync.hasConflict || event.baseSha256 !== sync.baseSha256)
        throw new LiveRefusal({ code: "base" });
      if (event.expectedVersion !== sync.editorVersion) throw new LiveRefusal({ code: "version" });
      if (event.selection !== undefined && event.selection !== context.selection())
        throw new LiveRefusal({ code: "selection" });
      if (context.isReadOnlyForApply() && operation === "applyEdits")
        throw new LiveRefusal({ code: "viewing" });
    };
    checkTarget();
    // ProjectWriteFileInput accepts at most 64 live ids; drain this batch before accepting more.
    if (sync.pendingLiveRequestIds.length >= 64) {
      if ((await sync.flush()).status !== "clean") throw new LiveRefusal({ code: "save_pending" });
      checkTarget();
    }
    if (spec.isMutationSupported !== undefined && !spec.isMutationSupported(api, operation)) {
      throw new LiveRefusal({ code: "unsupported" });
    }
    const expectVersion = stringField(payload, "expectVersion");
    if (expectVersion === undefined) throw new LiveRefusal({ code: "invalid-step" });
    return await spec.runMutate({ api, sync, payload, expectVersion, checkTarget });
  } catch (error) {
    if (isLiveRefusal(error)) {
      const reason =
        error.code === "stale-version"
          ? "version"
          : spec.mapReadOnlyRefusal && error.code === "read-only"
            ? "viewing"
            : error.code;
      return liveStale(event, reason, sync, spec.mutatingOps);
    }
    const reason = error instanceof Error ? error.message.slice(0, 200) : "failed";
    if (!spec.mutatingOps.has(operation)) {
      return liveStale(event, reason, null, spec.mutatingOps);
    }
    // A worker failure is ambiguous. Never offer "not_applied" as reconciliation proof.
    return liveFailed(event, reason);
  }
}
