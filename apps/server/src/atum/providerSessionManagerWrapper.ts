import type { ProviderSessionId, ThreadId } from "@t3tools/contracts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import {
  requireCloudBrowserRelayAttachment,
  type AtumOpenSessionFlags,
} from "@t3tools/shared/workMcpSession";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import { assertCompanySessionLaunchAllowed } from "./company/companyLaunchGuard.ts";
import { getActiveCompanyMode } from "./company/companyMode.ts";
import { assertPathInsideCompanyRoot } from "./company/companyProjectGuard.ts";
import { holdProviderInstallation } from "./providerInstallationGateWrapper.ts";
import { unattendedProviderRefusal } from "./unattendedPolicy.ts";
import { AtumTurnExtraAppContext } from "./workAppContextWrapper.ts";
import { AtumPendingSessionFlagsRef } from "./workOrchestrationContext.ts";

/**
 * Propagates `unattended` and `cloudBrowserRelay` flags from `wrapProviderSessionManagerForAtum`
 * through stock `ProviderSessionManager.ts` into the wrapped `ProviderAdapter.openSession` call.
 */
export const AtumActiveOpenSessionFlags = Context.Reference<AtumOpenSessionFlags | undefined>(
  "t3/atum/AtumActiveOpenSessionFlags",
  { defaultValue: () => undefined },
);

const registerSessionScope = Context.Reference<((scope: Scope.Closeable) => Effect.Effect<void>) | undefined>(
  "t3/atum/registerSessionScope", { defaultValue: () => undefined },
);

export type AtumProviderSessionOpenInput = Parameters<
  ProviderSessionManager.ProviderSessionManagerV2Shape["open"]
>[0] &
  AtumOpenSessionFlags;

/**
 * Wraps `ProviderAdapterRegistry` to enforce Atum session & turn invariants while keeping
 * upstream `ProviderSessionManager.ts` byte-identical to `v0.1.17`:
 * 1. Forwards `AtumActiveOpenSessionFlags` (`unattended`, `cloudBrowserRelay`) to `adapter.openSession`
 *    and forces `supportsMultipleProviderThreadsPerSession: false` for isolated sessions.
 * 2. Merges `AtumTurnExtraAppContext` into `startTurn` and `steerTurn`.
 * 3. Holds `holdProviderInstallation` turn leases until `turn.terminal` or session `Scope` finalizer
 *    (`REQ-PROVIDER-AUTO-UPDATE-01`).
 */
export function wrapProviderAdapterRegistryForAtum<E, R>(
  baseLayer: Layer.Layer<ProviderAdapterRegistry.ProviderAdapterRegistryV2, E, R>,
): Layer.Layer<ProviderAdapterRegistry.ProviderAdapterRegistryV2, E, R> {
  return Layer.effect(
    ProviderAdapterRegistry.ProviderAdapterRegistryV2,
    Effect.gen(function* () {
      const base = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
      const installationGateOpt = yield* Effect.serviceOption(
        ProviderInstallationGate.ProviderInstallationGate,
      );

      const wrapAdapter = (
        adapter: ProviderAdapter.ProviderAdapter["Service"],
      ): ProviderAdapter.ProviderAdapter["Service"] => ({
        ...adapter,
        openSession: Effect.fn("AtumProviderAdapter.openSession")(function* (rawInput) {
          const activeFlags = yield* AtumActiveOpenSessionFlags;
          const openFlags: AtumOpenSessionFlags = {
            ...activeFlags,
            ...(rawInput as AtumOpenSessionFlags),
          };
          const isolated = openFlags.unattended === true || openFlags.cloudBrowserRelay === true;
          const activeTurnLeases = new Map<string, Scope.Closeable>();
          const closeAllTurnLeases = Effect.gen(function* () {
            const leases = Array.from(activeTurnLeases.values());
            activeTurnLeases.clear();
            yield* Effect.forEach(leases, (lease) => Scope.close(lease, Exit.void), {
              discard: true,
            });
          });
          // Register before opening. LIFO finalizers must stop the provider before releasing leases.
          const scope = yield* Scope.fork(yield* Scope.Scope);
          const register = yield* registerSessionScope;
          if (register) yield* register(scope);
          yield* Scope.addFinalizer(scope, closeAllTurnLeases);
          const session = yield* adapter.openSession({
            ...rawInput,
            ...(openFlags.unattended ? { unattended: true as const } : {}),
            ...(openFlags.cloudBrowserRelay ? { cloudBrowserRelay: true as const } : {}),
          } as ProviderAdapter.ProviderAdapterOpenSessionInput & AtumOpenSessionFlags).pipe(Effect.provideService(Scope.Scope, scope));

          const wrappedEvents = session.events.pipe(
            Stream.tap((event) =>
              event.type === "turn.terminal"
                ? Effect.suspend(() => {
                    const key = `${event.providerThreadId}:${event.runOrdinal}`;
                    const lease = activeTurnLeases.get(key);
                    if (lease === undefined) return Effect.void;
                    activeTurnLeases.delete(key);
                    return Scope.close(lease, Exit.void).pipe(Effect.ignore);
                  })
                : Effect.void,
            ),
          );

          const providerSession = isolated
            ? {
                ...session.providerSession,
                capabilities: {
                  ...session.providerSession.capabilities,
                  sessions: {
                    ...session.providerSession.capabilities.sessions,
                    supportsMultipleProviderThreadsPerSession: false,
                  },
                },
              }
            : session.providerSession;

          return {
            ...session,
            providerSession,
            events: wrappedEvents,
            startTurn: (turnInput) =>
              Effect.gen(function* () {
                const extraAppContext = yield* AtumTurnExtraAppContext;
                const mergedAppContext =
                  extraAppContext.length === 0
                    ? turnInput.appContext
                    : [...(turnInput.appContext ?? []), ...extraAppContext];
                const effectiveInput =
                  mergedAppContext === undefined
                    ? turnInput
                    : { ...turnInput, appContext: mergedAppContext };

                if (Option.isNone(installationGateOpt)) {
                  return yield* session.startTurn(effectiveInput);
                }
                const lease = yield* Scope.make();
                const leaseKey = `${turnInput.providerThread.id}:${turnInput.runOrdinal}`;
                yield* holdProviderInstallation(
                  installationGateOpt.value,
                  adapter.instanceId,
                ).pipe(
                  Effect.provideService(Scope.Scope, lease),
                  Effect.onError(() => Scope.close(lease, Exit.void)),
                );
                const prev = activeTurnLeases.get(leaseKey);
                activeTurnLeases.set(leaseKey, lease);
                if (prev !== undefined && prev !== lease) {
                  yield* Scope.close(prev, Exit.void).pipe(Effect.ignore);
                }
                return yield* session.startTurn(effectiveInput).pipe(
                  Effect.onError(() =>
                    Effect.suspend(() => {
                      if (activeTurnLeases.get(leaseKey) === lease) {
                        activeTurnLeases.delete(leaseKey);
                      }
                      return Scope.close(lease, Exit.void).pipe(Effect.ignore);
                    }),
                  ),
                );
              }),
            steerTurn: (steerInput) =>
              Effect.flatMap(AtumTurnExtraAppContext, (extraAppContext) => {
                const mergedAppContext =
                  extraAppContext.length === 0
                    ? steerInput.appContext
                    : [...(steerInput.appContext ?? []), ...extraAppContext];
                return session.steerTurn(
                  mergedAppContext === undefined
                    ? steerInput
                    : { ...steerInput, appContext: mergedAppContext },
                );
              }),
          };
        }),
      });

      return ProviderAdapterRegistry.ProviderAdapterRegistryV2.of({
        ...base,
        get: (instanceId) => base.get(instanceId).pipe(Effect.map(wrapAdapter)),
      });
    }),
  ).pipe(Layer.provide(baseLayer));
}

interface RecordedSessionFlags {
  readonly unattended: boolean;
  readonly cloudBrowserRelay: boolean;
  readonly attachedThreadIds: Set<ThreadId>;
}

/**
 * Wraps upstream `ProviderSessionManagerV2` to enforce Company Mode launch/root guards,
 * unattended/cloudBrowserRelay provider allowlists and dedicated-session isolation,
 * `AtumPendingSessionFlagsRef` merging, and uninterruptible release teardown — keeping
 * `apps/server/src/orchestration-v2/ProviderSessionManager.ts` byte-identical to `v0.1.17`.
 */
export function wrapProviderSessionManagerForAtum<E, R>(
  baseLayer: Layer.Layer<ProviderSessionManager.ProviderSessionManagerV2, E, R>,
): Layer.Layer<
  ProviderSessionManager.ProviderSessionManagerV2,
  E,
  R | ProviderAdapterRegistry.ProviderAdapterRegistryV2 | McpProviderSessions.McpProviderSessions
> {
  return Layer.effect(
    ProviderSessionManager.ProviderSessionManagerV2,
    Effect.gen(function* () {
      const base = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const registry = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      const flagsBySessionId = new Map<ProviderSessionId, RecordedSessionFlags>();

      const opening = yield* KeyedLock.make<ProviderSessionId>();
      const scopes = new Map<ProviderSessionId, Scope.Closeable>();
      const protectRelease = <T, E>(id: ProviderSessionId, release: Effect.Effect<T, E>) =>
        Effect.suspend(() => {
          const scope = scopes.get(id);
          return release.pipe(Effect.onInterrupt(() =>
            Effect.gen(function* () {
              if (scope === undefined || scopes.get(id) !== scope || (yield* base.isLive(id))) return;
              // The stock manager can be interrupted after removal, before initiating close.
              yield* Scope.close(scope, Exit.void).pipe(Effect.forkDetach({ startImmediately: true }));
            }),
          ));
        });

      return ProviderSessionManager.ProviderSessionManagerV2.of({
        ...base,
        open: Effect.fn("AtumProviderSessionManager.open")(function* (
          rawInput: AtumProviderSessionOpenInput,
        ) {
          const pendingFlags = yield* AtumPendingSessionFlagsRef;
          const input: AtumProviderSessionOpenInput =
            pendingFlags === undefined
              ? rawInput
              : {
                  ...rawInput,
                  ...(rawInput.unattended === undefined && pendingFlags.unattended === true
                    ? { unattended: true as const }
                    : {}),
                  ...(rawInput.cloudBrowserRelay === undefined &&
                  pendingFlags.cloudBrowserRelay === true
                    ? { cloudBrowserRelay: true as const }
                    : {}),
                };

          const openError = (cause: unknown) =>
            new ProviderSessionManager.ProviderSessionOpenError({
              instanceId: input.modelSelection.instanceId,
              providerSessionId: input.providerSessionId,
              cause,
            });

          const companyModeActive = yield* getActiveCompanyMode;
          if (companyModeActive !== null) {
            yield* assertCompanySessionLaunchAllowed(companyModeActive, {
              instanceId: input.modelSelection.instanceId,
              expectedDriver: input.expectedDriver,
            }).pipe(Effect.mapError(openError));
            if (input.runtimePolicy.cwd !== null) {
              yield* assertPathInsideCompanyRoot(
                companyModeActive,
                input.runtimePolicy.cwd,
                "Provider session cwd",
              ).pipe(Effect.mapError(openError));
            }
          }

          if (input.cloudBrowserRelay) {
            yield* requireCloudBrowserRelayAttachment(mcpSessions, input.threadId).pipe(
              Effect.mapError(openError),
            );
          }

          const adapter = yield* registry
            .get(input.modelSelection.instanceId)
            .pipe(Effect.mapError(openError));
          if (companyModeActive !== null) {
            yield* assertCompanySessionLaunchAllowed(companyModeActive, {
              instanceId: input.modelSelection.instanceId,
              actualDriver: adapter.driver,
            }).pipe(Effect.mapError(openError));
          }
          if (input.unattended) {
            const refusal = unattendedProviderRefusal(adapter.driver);
            if (refusal !== undefined) return yield* openError(refusal);
          }
          if (
            input.cloudBrowserRelay &&
            adapter.driver !== "claudeAgent" &&
            adapter.driver !== "codex" &&
            adapter.driver !== "antigravity"
          ) {
            return yield* openError(
              "Cloud browser relay supports Claude, Codex, and Antigravity.",
            );
          }

          const existing = (yield* base.isLive(input.providerSessionId)) ? flagsBySessionId.get(input.providerSessionId) : undefined;
          if (existing !== undefined) {
            const attached = existing.attachedThreadIds.has(input.threadId);
            if (
              Boolean(input.unattended) !== existing.unattended ||
              (input.unattended && !attached)
            ) {
              return yield* openError("Unattended launch requires a dedicated provider session.");
            }
            if (
              Boolean(input.cloudBrowserRelay) !== existing.cloudBrowserRelay ||
              (input.cloudBrowserRelay && !attached)
            ) {
              return yield* openError(
                "Cloud browser relay requires a dedicated provider session.",
              );
            }
          }

          const openFlags: AtumOpenSessionFlags = {
            ...(input.unattended ? { unattended: true as const } : {}),
            ...(input.cloudBrowserRelay ? { cloudBrowserRelay: true as const } : {}),
          };

          const handle = yield* base.open(input).pipe(
            Effect.provideService(AtumActiveOpenSessionFlags, openFlags),
            Effect.provideService(registerSessionScope, (scope) => {
              const id = input.providerSessionId;
              scopes.set(id, scope);
              flagsBySessionId.set(id, {
                unattended: input.unattended === true,
                cloudBrowserRelay: input.cloudBrowserRelay === true,
                attachedThreadIds: new Set([input.threadId]),
              });
              return Scope.addFinalizer(scope, Effect.sync(() => {
                if (scopes.get(id) === scope) {
                  scopes.delete(id);
                  flagsBySessionId.delete(id);
                }
              }));
            }),
          );

          flagsBySessionId.get(input.providerSessionId)?.attachedThreadIds.add(input.threadId);
          return handle;
        }, (effect, input) => opening.withLock(input.providerSessionId, effect)),
        close: (id) => protectRelease(id, base.close(id)),
        release: (input) => protectRelease(input.providerSessionId, base.release(input)),
        releaseUnlessBusy: (input) => protectRelease(input.providerSessionId, base.releaseUnlessBusy(input)),
        detach: (input) => protectRelease(input.providerSessionId, base.detach(input)),
        closeInstance: (instanceId) => Effect.suspend(() => {
          let release = base.closeInstance(instanceId);
          for (const id of scopes.keys()) release = protectRelease(id, release);
          return release;
        }),
        shutdown: base.shutdown.pipe(
          Effect.ensuring(
            Effect.sync(() => {
              flagsBySessionId.clear();
            }),
          ),
        ),
      });
    }),
  ).pipe(Layer.provide(baseLayer));
}
