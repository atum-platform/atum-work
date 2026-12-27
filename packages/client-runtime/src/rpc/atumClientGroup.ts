import {
  RpcScopeAuthorization,
  WorkWsRpcGroup,
} from "@t3tools/contracts";

import { WsRpcClientGroup as UpstreamWsRpcClientGroup } from "./clientGroup.ts";

export const WsRpcClientGroup = UpstreamWsRpcClientGroup.merge(WorkWsRpcGroup).middleware(
  RpcScopeAuthorization,
);
