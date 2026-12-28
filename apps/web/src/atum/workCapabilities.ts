import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ServerConfig } from "@t3tools/contracts";
import { WORK_WS_METHODS, type WorkEnvironmentCapabilities } from "@t3tools/shared/workRpc";
import { useEffect, useSyncExternalStore } from "react";

import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  cachedWorkCapabilitiesByEnvironment,
  inflightWorkCapabilitiesByEnvironment,
  notifyWorkCapabilitiesListeners,
  resetWorkCapabilitiesCacheForTests,
  subscribeWorkCapabilities,
} from "./workCapabilitiesCache";
import { createWorkRpcCommand } from "./workRpcClient";

const DEFAULT_WORK_CAPABILITIES: WorkEnvironmentCapabilities = {
  workStarters: false,
  binaryFileWrites: false,
  loopbackBootstrapAuth: false,
};

type LegacyCapabilities = {
  readonly workStarters?: boolean | undefined;
  readonly binaryFileWrites?: boolean | undefined;
  readonly loopbackBootstrapAuth?: boolean | undefined;
};

let cachedCommand:
  | ReturnType<typeof createWorkRpcCommand<typeof WORK_WS_METHODS.workEnvironmentCapabilities>>
  | undefined;

function getCapabilitiesCommand() {
  cachedCommand ??= createWorkRpcCommand({
    label: "environment-data:work:capabilities",
    tag: WORK_WS_METHODS.workEnvironmentCapabilities,
  });
  return cachedCommand;
}

function requestCapabilities(environmentId: EnvironmentId) {
  if (
    cachedWorkCapabilitiesByEnvironment.has(environmentId) ||
    inflightWorkCapabilitiesByEnvironment.has(environmentId)
  ) {
    return;
  }
  const request = Symbol();
  inflightWorkCapabilitiesByEnvironment.set(environmentId, request);
  void runAtomCommand(
    appAtomRegistry,
    getCapabilitiesCommand(),
    { environmentId, input: {} },
    { reportFailure: false, reportDefect: false },
  )
    .then((result) => {
      if (
        inflightWorkCapabilitiesByEnvironment.get(environmentId) === request &&
        result._tag === "Success"
      ) {
        cachedWorkCapabilitiesByEnvironment.set(environmentId, result.value);
        notifyWorkCapabilitiesListeners();
      }
    })
    .catch(() => undefined)
    .finally(() => {
      if (inflightWorkCapabilitiesByEnvironment.get(environmentId) === request)
        inflightWorkCapabilitiesByEnvironment.delete(environmentId);
    });
}

export { resetWorkCapabilitiesCacheForTests };

export function readLegacyWorkCapabilities(
  serverConfig: Pick<ServerConfig, "environment"> | null | undefined,
): LegacyCapabilities | undefined {
  return serverConfig?.environment.capabilities as LegacyCapabilities | undefined;
}

export function useAtumWorkCapabilities(
  environmentId: EnvironmentId | null,
  serverConfig: Pick<ServerConfig, "environment"> | null | undefined,
): WorkEnvironmentCapabilities {
  const cached = useSyncExternalStore(
    subscribeWorkCapabilities,
    () => (environmentId === null ? undefined : cachedWorkCapabilitiesByEnvironment.get(environmentId)),
    () => undefined,
  );
  const legacy = readLegacyWorkCapabilities(serverConfig);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Queries Work-only capabilities once per connected environment when not already advertised on ServerConfig.
  useEffect(() => {
    if (environmentId === null || serverConfig == null) return;
    if (
      legacy?.workStarters !== undefined &&
      legacy?.binaryFileWrites !== undefined &&
      legacy?.loopbackBootstrapAuth !== undefined
    )
      return;
    requestCapabilities(environmentId);
  }, [
    environmentId,
    serverConfig,
    legacy?.workStarters,
    legacy?.binaryFileWrites,
    legacy?.loopbackBootstrapAuth,
  ]);

  return {
    workStarters:
      legacy?.workStarters ?? cached?.workStarters ?? DEFAULT_WORK_CAPABILITIES.workStarters,
    binaryFileWrites:
      legacy?.binaryFileWrites ??
      cached?.binaryFileWrites ??
      DEFAULT_WORK_CAPABILITIES.binaryFileWrites,
    loopbackBootstrapAuth:
      legacy?.loopbackBootstrapAuth ??
      cached?.loopbackBootstrapAuth ??
      DEFAULT_WORK_CAPABILITIES.loopbackBootstrapAuth,
  };
}
