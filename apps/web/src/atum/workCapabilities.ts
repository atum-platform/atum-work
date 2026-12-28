import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ServerConfig } from "@t3tools/contracts";
import { WORK_WS_METHODS, type WorkEnvironmentCapabilities } from "@t3tools/shared/workRpc";
import { useEffect, useRef, useSyncExternalStore } from "react";

import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  cachedWorkCapabilitiesByEnvironment,
  inflightWorkCapabilitiesByEnvironment,
  invalidateWorkCapabilitiesCache,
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

const TRANSIENT_FAILURE_RETRY_MS = 30_000;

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

function isUnsupportedRpcFailure(cause: unknown): boolean {
  const text =
    cause instanceof Error
      ? `${cause.name} ${cause.message}`
      : typeof cause === "string"
        ? cause
        : JSON.stringify(cause ?? "");
  return /not found|unknown method|unsupported|method.*not.*implement|rpc.*not.*registered/i.test(
    text,
  );
}

function requestCapabilities(environmentId: EnvironmentId) {
  const existing = cachedWorkCapabilitiesByEnvironment.get(environmentId);
  const now = Date.now();
  if (
    inflightWorkCapabilitiesByEnvironment.has(environmentId) ||
    (existing !== undefined &&
      (existing.retryAfter === undefined || now < existing.retryAfter))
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
      if (inflightWorkCapabilitiesByEnvironment.get(environmentId) !== request) return;
      const fetchedAt = Date.now();
      if (result._tag === "Success") {
        cachedWorkCapabilitiesByEnvironment.set(environmentId, {
          capabilities: result.value,
          fetchedAt,
        });
        notifyWorkCapabilitiesListeners();
        return;
      }
      const unsupported = isUnsupportedRpcFailure(result.cause);
      cachedWorkCapabilitiesByEnvironment.set(environmentId, {
        capabilities: DEFAULT_WORK_CAPABILITIES,
        fetchedAt,
        ...(unsupported
          ? { unsupported: true }
          : { retryAfter: fetchedAt + TRANSIENT_FAILURE_RETRY_MS }),
      });
      notifyWorkCapabilitiesListeners();
    })
    .catch((error) => {
      if (inflightWorkCapabilitiesByEnvironment.get(environmentId) !== request) return;
      const fetchedAt = Date.now();
      const unsupported = isUnsupportedRpcFailure(error);
      cachedWorkCapabilitiesByEnvironment.set(environmentId, {
        capabilities: DEFAULT_WORK_CAPABILITIES,
        fetchedAt,
        ...(unsupported
          ? { unsupported: true }
          : { retryAfter: fetchedAt + TRANSIENT_FAILURE_RETRY_MS }),
      });
      notifyWorkCapabilitiesListeners();
    })
    .finally(() => {
      if (inflightWorkCapabilitiesByEnvironment.get(environmentId) === request)
        inflightWorkCapabilitiesByEnvironment.delete(environmentId);
    });
}

export { invalidateWorkCapabilitiesCache, resetWorkCapabilitiesCacheForTests };

export function readLegacyWorkCapabilities(
  serverConfig: Pick<ServerConfig, "environment"> | null | undefined,
): LegacyCapabilities | undefined {
  return serverConfig?.environment.capabilities as LegacyCapabilities | undefined;
}

export function useAtumWorkCapabilities(
  environmentId: EnvironmentId | null,
  serverConfig: Pick<ServerConfig, "environment"> | null | undefined,
): WorkEnvironmentCapabilities {
  const cachedEntry = useSyncExternalStore(
    subscribeWorkCapabilities,
    () => (environmentId === null ? undefined : cachedWorkCapabilitiesByEnvironment.get(environmentId)),
    () => undefined,
  );
  const cached = cachedEntry?.capabilities;
  const legacy = readLegacyWorkCapabilities(serverConfig);
  const prevServerConfigRef = useRef<Pick<ServerConfig, "environment"> | null | undefined>(
    undefined,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Queries Work-only capabilities once per connected environment when not already advertised on ServerConfig, invalidating on reconnect.
  useEffect(() => {
    const prevConfig = prevServerConfigRef.current;
    prevServerConfigRef.current = serverConfig;
    if (environmentId === null) return;
    if (serverConfig == null) {
      if (prevConfig != null) {
        invalidateWorkCapabilitiesCache(environmentId);
      }
      return;
    }
    if (prevConfig != null && prevConfig !== serverConfig) {
      invalidateWorkCapabilitiesCache(environmentId);
    }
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
