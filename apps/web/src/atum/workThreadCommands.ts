import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
} from "@t3tools/client-runtime/state/runtime";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts";

import { connectionAtomRuntime } from "../connection/runtime";

const scheduler = createAtomCommandScheduler();

export const launchWorkThreadCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:thread:launch",
  tag: ORCHESTRATION_V2_WS_METHODS.launchThread,
  scheduler,
});
