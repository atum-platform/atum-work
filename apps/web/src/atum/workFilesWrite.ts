import { WORK_WS_METHODS } from "@t3tools/shared/workRpc";

import { createWorkRpcCommand } from "./workRpcClient";

export const workFilesWriteCommand = createWorkRpcCommand({
  label: "environment-data:work:files:write",
  tag: WORK_WS_METHODS.workFilesWrite,
});
