import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ServerConfig } from "@t3tools/contracts";
import { WORK_WS_METHODS, type WorkEnvironmentCapabilities } from "@t3tools/shared/workRpc";
import { useEffect, useSyncExternalStore } from "react";

import { appAtomRegistry } from "../rpc/atomRegistry";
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

const cachedByEnvironment = new Map<EnvironmentId, WorkEnvironmentCapabilities>();
const inflightByEnvironment = new Map<EnvironmentId, symbol>();
const listeners = new Set<() => void>();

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

function notify() {
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function requestCapabilities(environmentId: EnvironmentId) {
  if (cachedByEnvironment.has(environmentId) || inflightByEnvironment.has(environmentId)) {
    return;
  }
  const request = Symbol();
  inflightByEnvironment.set(environmentId, request);
  void runAtomCommand(
    appAtomRegistry,
    getCapabilitiesCommand(),
    { environmentId, input: {} },
    { reportFailure: false, reportDefect: false },
  )
    .then((result) => {
      if (inflightByEnvironment.get(environmentId) === request && result._tag === "Success") {
        cachedByEnvironment.set(environmentId, result.value);
        notify();
      }
    })
    .catch(() => undefined)
    .finally(() => {
      if (inflightByEnvironment.get(environmentId) === request)
        inflightByEnvironment.delete(environmentId);
    });
}

export function resetWorkCapabilitiesCacheForTests(): void {
  cachedByEnvironment.clear();
  inflightByEnvironment.clear();
  notify();
}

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
    subscribe,
    () => (environmentId === null ? undefined : cachedByEnvironment.get(environmentId)),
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
