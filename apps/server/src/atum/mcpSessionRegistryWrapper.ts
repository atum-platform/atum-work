import type { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SynchronizedRef from "effect/SynchronizedRef";

import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import { WORK_AGENT_MCP_PATH } from "../mcp/WorkToolView.ts";
import {
  grantsFile as nativeGrantsFile,
  token as nativeToken,
  toolsEndpoint as nativeEndpoint,
} from "../mcp/toolkits/atum/config.ts";
import { ForwardAdmissionError, forwardGrantsFile } from "../mcp/toolkits/atum/forwardAdmission.ts";
import { provisionNativeCaller } from "../mcp/toolkits/atum/nativeCaller.ts";

export interface AtumMcpCredentialRequest extends McpSessionRegistry.McpCredentialRequest {
  readonly workPresentation?: boolean;
  /** Only these tools list and run for the token; omitted means every tool its capabilities reach. */
  readonly toolAllowList?: ReadonlySet<string>;
}

interface AtumSessionMeta {
  readonly threadId: ThreadId;
  readonly workPresentation: boolean;
  readonly toolAllowList?: ReadonlySet<string> | undefined;
}

interface AtumWorkPresentationLookup {
  readonly isWorkPresentation: (threadId: ThreadId) => Effect.Effect<boolean>;
}

let activeAtumWorkRegistry: AtumWorkPresentationLookup | undefined;

export const isActiveMcpWorkPresentation = (threadId: ThreadId): Effect.Effect<boolean> =>
  activeAtumWorkRegistry
    ? activeAtumWorkRegistry.isWorkPresentation(threadId)
    : Effect.succeed(false);

export const issueAtumMcpCredential = (
  registry: McpSessionRegistry.McpSessionRegistry["Service"],
  request: AtumMcpCredentialRequest,
): Effect.Effect<McpSessionRegistry.McpIssuedCredential> =>
  registry.issue(request as McpSessionRegistry.McpCredentialRequest);

/**
 * Wraps upstream `McpSessionRegistry` to track Atum's `workPresentation`,
 * `toolAllowList`, `/mcp/agent` endpoint rewrite, and native caller
 * provisioning while keeping `McpSessionRegistry.ts` untouched upstream.
 */
export function wrapMcpSessionRegistryForAtum<E, R>(
  baseLayer: Layer.Layer<McpSessionRegistry.McpSessionRegistry, E, R>,
): Layer.Layer<McpSessionRegistry.McpSessionRegistry, E, R> {
  return Layer.effect(
    McpSessionRegistry.McpSessionRegistry,
    Effect.gen(function* () {
      const base = yield* McpSessionRegistry.McpSessionRegistry;
      const metaRef = yield* SynchronizedRef.make<ReadonlyMap<string, AtumSessionMeta>>(new Map());

      const isWorkPresentation = Effect.fn("AtumMcpSessionRegistry.isWorkPresentation")(function* (
        threadId: ThreadId,
      ) {
        const meta = yield* SynchronizedRef.get(metaRef);
        for (const entry of meta.values()) {
          if (entry.threadId === threadId && entry.workPresentation) {
            return true;
          }
        }
        return false;
      });

      const lookup: AtumWorkPresentationLookup = { isWorkPresentation };
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          activeAtumWorkRegistry = lookup;
        }),
        () =>
          Effect.sync(() => {
            if (activeAtumWorkRegistry === lookup) {
              activeAtumWorkRegistry = undefined;
            }
          }),
      );

      return McpSessionRegistry.McpSessionRegistry.of({
        ...base,
        issue: Effect.fn("AtumMcpSessionRegistry.issue")(function* (rawRequest) {
          const request = rawRequest as AtumMcpCredentialRequest;
          const issued = yield* base.issue(rawRequest);
          const workPresentation = request.workPresentation === true;
          const toolAllowList = request.toolAllowList;

          if (forwardGrantsFile && nativeEndpoint && nativeToken && nativeGrantsFile) {
            yield* Effect.tryPromise({
              try: () =>
                provisionNativeCaller({
                  forwardPath: forwardGrantsFile!,
                  grantsPath: nativeGrantsFile!,
                  endpoint: nativeEndpoint!,
                  token: nativeToken!,
                  caller: {
                    threadId: issued.config.threadId,
                    providerSessionId: issued.config.providerSessionId,
                    providerInstanceId: issued.config.providerInstanceId,
                  },
                }),
              catch: () =>
                new ForwardAdmissionError({ message: "Native caller provisioning failed" }),
            }).pipe(
              Effect.onError(() => base.revokeProviderSession(issued.config.providerSessionId)),
              Effect.orDie,
            );
          }

          yield* SynchronizedRef.update(metaRef, (records) => {
            const next = new Map(records);
            next.set(issued.config.providerSessionId, {
              threadId: issued.config.threadId,
              workPresentation,
              toolAllowList,
            });
            return next;
          });

          return {
            config: {
              ...issued.config,
              endpoint: workPresentation
                ? new URL(WORK_AGENT_MCP_PATH, issued.config.endpoint).href
                : issued.config.endpoint,
              workPresentation,
              ...(toolAllowList === undefined ? {} : { toolAllowList }),
            },
          };
        }),
        resolve: Effect.fn("AtumMcpSessionRegistry.resolve")(function* (rawToken) {
          const scope = yield* base.resolve(rawToken);
          if (scope === undefined) return undefined;
          const meta = (yield* SynchronizedRef.get(metaRef)).get(scope.thread.providerSessionId);
          // A concurrent revocation may have removed the Work restrictions during resolve.
          if (meta === undefined) return undefined;
          return {
            ...scope,
            thread: {
              ...scope.thread,
              workPresentation: meta.workPresentation === true,
            },
            ...(meta.toolAllowList === undefined ? {} : { toolAllowList: meta.toolAllowList }),
          };
        }),
        revokeProviderSession: Effect.fn("AtumMcpSessionRegistry.revokeProviderSession")(
          function* (providerSessionId) {
            yield* base.revokeProviderSession(providerSessionId);
            yield* SynchronizedRef.update(metaRef, (records) => {
              if (!records.has(providerSessionId)) return records;
              const next = new Map(records);
              next.delete(providerSessionId);
              return next;
            });
          },
        ),
        revokeThread: Effect.fn("AtumMcpSessionRegistry.revokeThread")(function* (threadId) {
          yield* base.revokeThread(threadId);
          yield* SynchronizedRef.update(metaRef, (records) => {
            const next = new Map(records);
            for (const [key, entry] of records) {
              if (entry.threadId === threadId) {
                next.delete(key);
              }
            }
            return next;
          });
        }),
        revokeAll: base.revokeAll.pipe(Effect.andThen(SynchronizedRef.set(metaRef, new Map()))),
      });
    }),
  ).pipe(Layer.provide(baseLayer));
}
