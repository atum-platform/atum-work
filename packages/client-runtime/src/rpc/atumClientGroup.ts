import { RpcScopeAuthorization } from "@t3tools/contracts";
import { WorkWsRpcGroup } from "@t3tools/shared/workRpc";

import { WsRpcClientGroup as UpstreamWsRpcClientGroup } from "./clientGroup.ts";

export const WsRpcClientGroup = UpstreamWsRpcClientGroup.merge(WorkWsRpcGroup).middleware(
  RpcScopeAuthorization,
);
