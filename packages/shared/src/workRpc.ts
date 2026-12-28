import {
  EnvironmentAuthorizationError,
  ProjectFileOperation,
  ProviderInstanceId,
  RpcScopeAuthorization,
  ThreadId,
  TrimmedNonEmptyString,
  WS_METHODS,
  WorkDesignEditError,
  WorkDesignEditGrantInput,
  WorkDesignEditGrantResult,
  WorkFilesHistoryError,
  WorkFilesListHistoryInput,
  WorkFilesListHistoryResult,
  WorkFilesRestoreHistoryInput,
  WorkFilesRestoreHistoryResult,
  WorkPanelBrokerConnectInput,
  WorkPanelBrokerRespondInput,
  WorkPanelBrokerRpcError,
  WorkPanelBrokerServerEvent,
  WorkPanelBrokerUpdateOpenFilesInput,
  WorkPanelReportError,
  WorkPanelReportInput,
  WorkPanelReportResult,
  WorkPanelStreamEvent,
  WorkPanelSubscribeInput,
  WsRpcGroup,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Rpc, RpcGroup } from "effect/rpc";

import {
  AtumWorkSettings,
  AtumWorkSettingsError,
  AtumWorkSettingsPatch,
} from "./workSettings.ts";

export const WORK_WS_METHODS = {
  workPanelReport: "work.panel.report",
  workPanelSubscribe: "work.panel.subscribe",
  workPanelBrokerConnect: "work.panel.broker.connect",
  workPanelBrokerUpdateOpenFiles: "work.panel.broker.updateOpenFiles",
  workPanelBrokerRespond: "work.panel.broker.respond",
  workFilesWrite: "work.files.write",
  workFilesListHistory: "work.files.listHistory",
  workFilesRestoreHistory: "work.files.restoreHistory",
  workDesignEditGrant: "work.design.editGrant",
  workEnvironmentCapabilities: "work.environment.capabilities",
  workProvidersFreshness: "work.providers.freshness",
  workSettingsGet: "work.settings.get",
  workSettingsUpdate: "work.settings.update",
  workSettingsSubscribe: "work.settings.subscribe",
} as const;

export const ATUM_WS_METHODS = {
  ...WS_METHODS,
  ...WORK_WS_METHODS,
} as const;

export const WorkEnvironmentCapabilities = Schema.Struct({
  workStarters: Schema.Boolean,
  binaryFileWrites: Schema.Boolean,
  loopbackBootstrapAuth: Schema.Boolean,
});
export type WorkEnvironmentCapabilities = typeof WorkEnvironmentCapabilities.Type;

export const ServerProviderFreshness = Schema.Literals(["cached", "live"]);
export type ServerProviderFreshness = typeof ServerProviderFreshness.Type;

export const WorkProvidersFreshnessResult = Schema.Struct({
  freshnessByInstanceId: Schema.Record(ProviderInstanceId, ServerProviderFreshness),
});
export type WorkProvidersFreshnessResult = typeof WorkProvidersFreshnessResult.Type;

export const WorkFileFailure = Schema.Literals([
  "invalid_path",
  "workspace_path_outside_root",
  "path_not_file",
  "binary_file",
  "operation_failed",
  /** The file changed on disk since the writer loaded it; nothing was written. */
  "stale_file",
  "missing_base",
  "file_exists",
  "flush_conflict",
  "reconcile_required",
]);
export type WorkFileFailure = typeof WorkFileFailure.Type;

const WORK_FILE_PATH_MAX_LENGTH = 4096;

export const WorkFilesWriteInput = Schema.Struct({
  cwd: TrimmedNonEmptyString,
  relativePath: Schema.NonEmptyString.check(Schema.isMaxLength(WORK_FILE_PATH_MAX_LENGTH)),
  contents: Schema.String,
  /** `base64` carries a binary file's bytes, such as a .docx edited in Work. Default `utf8`. */
  encoding: Schema.optionalKey(Schema.Literals(["utf8", "base64"])),
  /**
   * SHA-256 (hex) of the file as the writer loaded it. The write fails with `stale_file` when
   * the file on disk no longer matches, so a user's save never overwrites a newer agent edit.
   * For Work threads (`threadId` present), `null` is allowed only for exclusive file creation.
   */
  expectedSha256: Schema.optionalKey(
    Schema.NullOr(Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/))),
  ),
  /** When set, routes the write through WorkFileWriter (C1-C6) instead of standalone writes. */
  threadId: Schema.optionalKey(ThreadId),
  /** Durable idempotency key for WorkFileWriter writes (C6). */
  requestId: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  /** Live-edit requestIds whose mutations are included for the first time in this saved buffer (§5.5). */
  liveRequestIds: Schema.optionalKey(
    Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(128))).check(
      Schema.isMaxLength(64),
    ),
  ),
  /** Optional explicit writer identity for WorkFileWriter; defaults to `user` for client writes. */
  writer: Schema.optionalKey(Schema.Literals(["user", "restore"])),
});
export type WorkFilesWriteInput = typeof WorkFilesWriteInput.Type;

export const WorkFilesWriteResult = Schema.Struct({
  relativePath: Schema.NonEmptyString,
  resultSha256: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/))),
  alreadyCommitted: Schema.optionalKey(Schema.Boolean),
  currentSha256: Schema.optionalKey(
    Schema.NullOr(Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/))),
  ),
});
export type WorkFilesWriteResult = typeof WorkFilesWriteResult.Type;

export class WorkFilesWriteError extends Schema.TaggedError<WorkFilesWriteError>()(
  "WorkFilesWriteError",
  {
    cwd: TrimmedNonEmptyString,
    relativePath: Schema.NonEmptyString,
    failure: WorkFileFailure,
    resolvedPath: Schema.optional(TrimmedNonEmptyString),
    resolvedWorkspaceRoot: Schema.optional(TrimmedNonEmptyString),
    operation: Schema.optional(ProjectFileOperation),
    operationPath: Schema.optional(Schema.NonEmptyString),
    currentSha256: Schema.optional(Schema.NullOr(Schema.String)),
    heldRequestId: Schema.optional(TrimmedNonEmptyString),
    message: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export const WorkSettingsUpdateInput = Schema.Struct({
  patch: AtumWorkSettingsPatch,
});
export type WorkSettingsUpdateInput = typeof WorkSettingsUpdateInput.Type;

const WsWorkPanelReportRpc = Rpc.make(WORK_WS_METHODS.workPanelReport, {
  payload: WorkPanelReportInput,
  success: WorkPanelReportResult,
  error: Schema.Union([WorkPanelReportError, EnvironmentAuthorizationError]),
});

const WsWorkPanelSubscribeRpc = Rpc.make(WORK_WS_METHODS.workPanelSubscribe, {
  payload: WorkPanelSubscribeInput,
  success: WorkPanelStreamEvent,
  error: Schema.Union([WorkPanelReportError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsWorkPanelBrokerConnectRpc = Rpc.make(WORK_WS_METHODS.workPanelBrokerConnect, {
  payload: WorkPanelBrokerConnectInput,
  success: WorkPanelBrokerServerEvent,
  error: Schema.Union([WorkPanelBrokerRpcError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsWorkPanelBrokerUpdateOpenFilesRpc = Rpc.make(
  WORK_WS_METHODS.workPanelBrokerUpdateOpenFiles,
  {
    payload: WorkPanelBrokerUpdateOpenFilesInput,
    success: Schema.Void,
    error: Schema.Union([WorkPanelBrokerRpcError, EnvironmentAuthorizationError]),
  },
);

const WsWorkPanelBrokerRespondRpc = Rpc.make(WORK_WS_METHODS.workPanelBrokerRespond, {
  payload: WorkPanelBrokerRespondInput,
  success: Schema.Void,
  error: Schema.Union([WorkPanelBrokerRpcError, EnvironmentAuthorizationError]),
});

const WsWorkFilesWriteRpc = Rpc.make(WORK_WS_METHODS.workFilesWrite, {
  payload: WorkFilesWriteInput,
  success: WorkFilesWriteResult,
  error: Schema.Union([WorkFilesWriteError, EnvironmentAuthorizationError]),
});

const WsWorkFilesListHistoryRpc = Rpc.make(WORK_WS_METHODS.workFilesListHistory, {
  payload: WorkFilesListHistoryInput,
  success: WorkFilesListHistoryResult,
  error: Schema.Union([WorkFilesHistoryError, EnvironmentAuthorizationError]),
});

const WsWorkFilesRestoreHistoryRpc = Rpc.make(WORK_WS_METHODS.workFilesRestoreHistory, {
  payload: WorkFilesRestoreHistoryInput,
  success: WorkFilesRestoreHistoryResult,
  error: Schema.Union([WorkFilesHistoryError, EnvironmentAuthorizationError]),
});

const WsWorkDesignEditGrantRpc = Rpc.make(WORK_WS_METHODS.workDesignEditGrant, {
  payload: WorkDesignEditGrantInput,
  success: WorkDesignEditGrantResult,
  error: Schema.Union([WorkDesignEditError, EnvironmentAuthorizationError]),
});

const WsWorkEnvironmentCapabilitiesRpc = Rpc.make(WORK_WS_METHODS.workEnvironmentCapabilities, {
  payload: Schema.Struct({}),
  success: WorkEnvironmentCapabilities,
  error: EnvironmentAuthorizationError,
});

const WsWorkProvidersFreshnessRpc = Rpc.make(WORK_WS_METHODS.workProvidersFreshness, {
  payload: Schema.Struct({}),
  success: WorkProvidersFreshnessResult,
  error: EnvironmentAuthorizationError,
});

const WsWorkSettingsGetRpc = Rpc.make(WORK_WS_METHODS.workSettingsGet, {
  payload: Schema.Struct({}),
  success: AtumWorkSettings,
  error: Schema.Union([AtumWorkSettingsError, EnvironmentAuthorizationError]),
});

const WsWorkSettingsUpdateRpc = Rpc.make(WORK_WS_METHODS.workSettingsUpdate, {
  payload: WorkSettingsUpdateInput,
  success: AtumWorkSettings,
  error: Schema.Union([AtumWorkSettingsError, EnvironmentAuthorizationError]),
});

const WsWorkSettingsSubscribeRpc = Rpc.make(WORK_WS_METHODS.workSettingsSubscribe, {
  payload: Schema.Struct({}),
  success: AtumWorkSettings,
  error: Schema.Union([AtumWorkSettingsError, EnvironmentAuthorizationError]),
  stream: true,
});

export const WorkWsRpcGroup = RpcGroup.make(
  WsWorkPanelReportRpc,
  WsWorkPanelSubscribeRpc,
  WsWorkPanelBrokerConnectRpc,
  WsWorkPanelBrokerUpdateOpenFilesRpc,
  WsWorkPanelBrokerRespondRpc,
  WsWorkFilesWriteRpc,
  WsWorkFilesListHistoryRpc,
  WsWorkFilesRestoreHistoryRpc,
  WsWorkDesignEditGrantRpc,
  WsWorkEnvironmentCapabilitiesRpc,
  WsWorkProvidersFreshnessRpc,
  WsWorkSettingsGetRpc,
  WsWorkSettingsUpdateRpc,
  WsWorkSettingsSubscribeRpc,
).middleware(RpcScopeAuthorization);

export const AtumWsRpcGroup = WsRpcGroup.merge(WorkWsRpcGroup).middleware(RpcScopeAuthorization);
