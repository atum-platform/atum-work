import {
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  ORCHESTRATION_V2_WS_METHODS,
  type AuthEnvironmentScope,
  type OrchestrationV2ThreadLaunchInput,
} from "@t3tools/contracts";

import {
  CLIENT_GUARDED_RPC_SCOPES,
  clientRpcRequiredScopes as upstreamClientRpcRequiredScopes,
  type ClientGuardedRpcTag,
} from "../../contracts/src/clientRpcPermissions.ts";
import { WORK_WS_METHODS } from "./workRpc.ts";

export { CLIENT_GUARDED_RPC_SCOPES, type ClientGuardedRpcTag };

export const WORK_CLIENT_GUARDED_RPC_SCOPES: Readonly<Record<string, AuthEnvironmentScope>> = {
  [WORK_WS_METHODS.workPanelReport]: AuthOrchestrationOperateScope,
  [WORK_WS_METHODS.workPanelSubscribe]: AuthOrchestrationOperateScope,
  [WORK_WS_METHODS.workPanelBrokerConnect]: AuthOrchestrationOperateScope,
  [WORK_WS_METHODS.workPanelBrokerUpdateOpenFiles]: AuthOrchestrationOperateScope,
  [WORK_WS_METHODS.workPanelBrokerRespond]: AuthOrchestrationOperateScope,
  [WORK_WS_METHODS.workFilesWrite]: AuthFilesystemWriteScope,
  [WORK_WS_METHODS.workFilesListHistory]: AuthFilesystemReadScope,
  [WORK_WS_METHODS.workFilesRestoreHistory]: AuthFilesystemWriteScope,
  [WORK_WS_METHODS.workDesignEditGrant]: AuthFilesystemReadScope,
  [WORK_WS_METHODS.workSettingsGet]: AuthOrchestrationReadScope,
  [WORK_WS_METHODS.workSettingsUpdate]: AuthSettingsWriteScope,
  [WORK_WS_METHODS.workSettingsSubscribe]: AuthOrchestrationReadScope,
};

export function clientRpcRequiredScopes(
  method: string,
  input: unknown,
): readonly AuthEnvironmentScope[] {
  if (
    method === ORCHESTRATION_V2_WS_METHODS.launchThread &&
    (input as OrchestrationV2ThreadLaunchInput | undefined)?.workFormat !== undefined
  ) {
    return [AuthOrchestrationOperateScope, AuthFilesystemWriteScope];
  }
  const workScope = WORK_CLIENT_GUARDED_RPC_SCOPES[method];
  if (workScope !== undefined) {
    return [workScope];
  }
  return upstreamClientRpcRequiredScopes(method, input);
}
