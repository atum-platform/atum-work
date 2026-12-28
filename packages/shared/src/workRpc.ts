import {
  EnvironmentAuthorizationError,
  ProviderInstanceId,
  RpcScopeAuthorization,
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

export const WORK_WS_METHODS = {
  workPanelReport: "work.panel.report",
  workPanelSubscribe: "work.panel.subscribe",
  workPanelBrokerConnect: "work.panel.broker.connect",
  workPanelBrokerUpdateOpenFiles: "work.panel.broker.updateOpenFiles",
  workPanelBrokerRespond: "work.panel.broker.respond",
  workFilesListHistory: "work.files.listHistory",
  workFilesRestoreHistory: "work.files.restoreHistory",
  workDesignEditGrant: "work.design.editGrant",
  workEnvironmentCapabilities: "work.environment.capabilities",
  workProvidersFreshness: "work.providers.freshness",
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

export const WorkWsRpcGroup = RpcGroup.make(
  WsWorkPanelReportRpc,
  WsWorkPanelSubscribeRpc,
  WsWorkPanelBrokerConnectRpc,
  WsWorkPanelBrokerUpdateOpenFilesRpc,
  WsWorkPanelBrokerRespondRpc,
  WsWorkFilesListHistoryRpc,
  WsWorkFilesRestoreHistoryRpc,
  WsWorkDesignEditGrantRpc,
  WsWorkEnvironmentCapabilitiesRpc,
  WsWorkProvidersFreshnessRpc,
).middleware(RpcScopeAuthorization);

export const AtumWsRpcGroup = WsRpcGroup.merge(WorkWsRpcGroup).middleware(RpcScopeAuthorization);
