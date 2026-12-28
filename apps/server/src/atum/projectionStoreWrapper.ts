import {
  type OrchestrationV2AppThread,
  OrchestrationV2AppThreadJson,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import {
  CONTINUABLE_WORK_ITEM_TYPES,
  providerFallbackShellFields,
  workFallbackOrder,
} from "../orchestration-v2/ProviderFallback.ts";
import {
  AtumWorkSettingsService,
  getAtumWorkSettingsOrDefault,
} from "./atumWorkSettingsService.ts";
import {
  AtumHiddenThreadCache,
  makeAtumHiddenThreadCache,
} from "./hiddenThreadCache.ts";

const decodeAppThread = Schema.decodeUnknownEffect(Schema.fromJsonString(OrchestrationV2AppThreadJson));
const encodeIdList = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));

/**
 * Hydrates Atum-only shell fields (`hidden`, `unattended`, `cloudBrowserRelay`, `companyBinding`,
 * `providerFallbackOrder`, `providerFallbackState`) onto an upstream `OrchestrationV2ThreadShell`
 * computed from a full `OrchestrationV2ThreadProjection`.
 */
export function hydrateAtumThreadShellFromProjection(
  projection: OrchestrationV2ThreadProjection,
  shell: OrchestrationV2ThreadShell,
): OrchestrationV2ThreadShell {
  const latestRun =
    shell.latestRunId === null
      ? null
      : (projection.runs.find((run) => run.id === shell.latestRunId) ?? null);
  const failedRunPerformedWork =
    latestRun !== null &&
    latestRun.status === "failed" &&
    projection.turnItems.some(
      (item) =>
        item.runId === latestRun.id &&
        CONTINUABLE_WORK_ITEM_TYPES.some((type) => type === item.type),
    );
  return {
    ...shell,
    ...(projection.thread.hidden === true ? { hidden: true } : {}),
    ...(projection.thread.unattended ? { unattended: true } : {}),
    ...(projection.thread.cloudBrowserRelay ? { cloudBrowserRelay: true } : {}),
    ...(projection.thread.companyBinding === undefined
      ? {}
      : { companyBinding: projection.thread.companyBinding }),
    ...providerFallbackShellFields(projection.thread, shell, failedRunPerformedWork),
  };
}

/**
 * Wraps upstream `ProjectionStore.layer` so `ProjectionStore.ts` remains byte-identical to
 * `v0.1.17` while preserving:
 * - hidden thread annotation on `listActiveShellIndex` and filtering on `listOlderSettled`
 *   (backed by `AtumHiddenThreadCache` S3),
 * - `workFallbackOrder` filtering on `getLimitRecoveryCandidates`,
 * - single-batch hydration of Atum shell fields (`hidden`, `unattended`, `cloudBrowserRelay`,
 *   `companyBinding`, `providerFallbackOrder`, `providerFallbackState`) on `getThreadShell` and
 *   `listThreadShells`.
 */
export function wrapProjectionStoreForAtum<E, R>(
  baseLayer: Layer.Layer<ProjectionStore.ProjectionStoreV2, E, R>,
): Layer.Layer<ProjectionStore.ProjectionStoreV2, E, R | SqlClient.SqlClient> {
  return Layer.effect(
    ProjectionStore.ProjectionStoreV2,
    Effect.gen(function* () {
      const base = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const workSettingsService = yield* Effect.serviceOption(AtumWorkSettingsService);
      const hiddenCacheOpt = yield* Effect.serviceOption(AtumHiddenThreadCache);
      const hiddenCache = Option.getOrElse(hiddenCacheOpt, () => makeAtumHiddenThreadCache(sql));

      const readWorkSettings = getAtumWorkSettingsOrDefault.pipe(
        Option.isSome(workSettingsService)
          ? Effect.provideService(AtumWorkSettingsService, workSettingsService.value)
          : (eff) => eff,
      );

      const hydrateShells = Effect.fn("AtumProjectionStore.hydrateShells")(function* (
        shells: ReadonlyArray<OrchestrationV2ThreadShell>,
      ) {
        if (shells.length === 0) return shells;
        const threadIds = shells.map((shell) => shell.id);
        const threadRows = yield* sql<{
          readonly thread_id: string;
          readonly payload_json: string;
        }>`
          SELECT thread_id, payload_json
          FROM orchestration_v2_projection_threads
          WHERE thread_id IN (SELECT value FROM json_each(${encodeIdList(threadIds)}))
        `.pipe(Effect.orElseSucceed(() => []));

        const threadById = new Map<ThreadId, OrchestrationV2AppThread>();
        for (const row of threadRows) {
          const decoded = yield* decodeAppThread(row.payload_json).pipe(Effect.option);
          if (Option.isSome(decoded)) {
            threadById.set(ThreadId.make(row.thread_id), decoded.value);
          }
        }

        const failedRunIds = shells
          .filter(
            (shell) =>
              shell.status === "failed" &&
              shell.lastErrorClass === "usage_limit" &&
              shell.latestRunId !== null,
          )
          .map((shell) => shell.latestRunId!);

        const performedWorkRunIds = new Set<string>();
        if (failedRunIds.length > 0) {
          const workRows = yield* sql<{ readonly run_id: string }>`
            SELECT DISTINCT run_id
            FROM orchestration_v2_projection_turn_items
            WHERE run_id IN (SELECT value FROM json_each(${encodeIdList(failedRunIds)}))
              AND type IN ${sql.in(CONTINUABLE_WORK_ITEM_TYPES)}
          `.pipe(Effect.orElseSucceed(() => []));
          for (const row of workRows) {
            performedWorkRunIds.add(row.run_id);
          }
        }

        return shells.map((shell): OrchestrationV2ThreadShell => {
          const thread = threadById.get(shell.id);
          if (thread === undefined) return shell;
          const performedWork =
            shell.latestRunId !== null && performedWorkRunIds.has(shell.latestRunId);
          return {
            ...shell,
            ...(thread.hidden === true ? { hidden: true } : {}),
            ...(thread.unattended ? { unattended: true } : {}),
            ...(thread.cloudBrowserRelay ? { cloudBrowserRelay: true } : {}),
            ...(thread.companyBinding === undefined
              ? {}
              : { companyBinding: thread.companyBinding }),
            ...providerFallbackShellFields(thread, shell, performedWork),
          };
        });
      });

      const maybeInvalidateHidden = (event: { readonly type: string }) =>
        event.type === "thread.created" ||
        event.type === "thread.deleted" ||
        event.type === "thread.archived" ||
        event.type === "thread.unarchived" ||
        event.type === "thread.metadata-updated"
          ? hiddenCache.invalidate
          : Effect.void;

      return ProjectionStore.ProjectionStoreV2.of({
        ...base,
        apply: (event) =>
          base.apply(event).pipe(Effect.tap(() => maybeInvalidateHidden(event))),
        applyStoredEvents: (events) =>
          base.applyStoredEvents(events).pipe(
            Effect.tap(() => events.some(({ event }) => event.type.startsWith("thread.")) ? hiddenCache.invalidate : Effect.void),
          ),
        getShellSnapshot: (options) =>
          base.getShellSnapshot(options).pipe(
            Effect.flatMap((snapshot) => hydrateShells(snapshot.threads).pipe(
              Effect.map((threads) => ({ ...snapshot, threads })),
            )),
          ),
        listActiveShellIndex: () =>
          Effect.gen(function* () {
            const [entries, hiddenIds] = yield* Effect.all([
              base.listActiveShellIndex(),
              hiddenCache.getHiddenThreadIds,
            ]);
            if (hiddenIds.size === 0) return entries;
            return entries.map((entry) =>
              hiddenIds.has(entry.id)
                ? ({ ...entry, hidden: true, settledAt: null } as typeof entry)
                : entry,
            );
          }),
        listOlderSettledThreads: (query) =>
          Effect.gen(function* () {
            const [listing, hiddenIds] = yield* Effect.all([
              base.listOlderSettledThreads(query),
              hiddenCache.getHiddenThreadIds,
            ]);
            if (hiddenIds.size === 0) return listing;
            return {
              ...listing,
              threadIds: listing.threadIds.filter((id) => !hiddenIds.has(id)),
            };
          }),
        readShellSnapshot: (options) =>
          base.readShellSnapshot(options).pipe(
            Effect.map((decodeEffect) =>
              decodeEffect.pipe(
                Effect.flatMap((snapshot) =>
                  hydrateShells(snapshot.threads).pipe(
                    Effect.map((threads) => ({ ...snapshot, threads })),
                  ),
                ),
              ),
            ),
          ),
        getThreadShell: (threadId) =>
          base.getThreadShell(threadId).pipe(
            Effect.flatMap((shell) =>
              shell === null
                ? Effect.succeed(null)
                : hydrateShells([shell]).pipe(Effect.map(([hydrated]) => hydrated ?? shell)),
            ),
          ),
        getLimitRecoveryCandidates: (options) =>
          Effect.gen(function* () {
            const [candidates, workSettings] = yield* Effect.all([
              base.getLimitRecoveryCandidates(options),
              readWorkSettings,
            ]);
            if (candidates.length === 0) return candidates;
            const filtered: Array<(typeof candidates)[number]> = [];
            for (const candidate of candidates) {
              const thread = yield* base
                .findThread(candidate.id)
                .pipe(Effect.orElseSucceed(() => null));
              if (thread !== null && workFallbackOrder(workSettings, thread).length > 0) {
                continue;
              }
              filtered.push(candidate);
            }
            return filtered;
          }),
      });
    }),
  ).pipe(Layer.provide(baseLayer));
}
