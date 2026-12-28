import { ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

const HIDDEN_CACHE_TTL_MS = 2_000;

export interface AtumHiddenThreadCacheShape {
  readonly getHiddenThreadIds: Effect.Effect<ReadonlySet<ThreadId>>;
  readonly invalidate: Effect.Effect<void>;
}

export class AtumHiddenThreadCache extends Context.Service<
  AtumHiddenThreadCache,
  AtumHiddenThreadCacheShape
>()("t3/atum/AtumHiddenThreadCache") {}

/**
 * Shared bounded TTL cache of hidden thread IDs backed by Wave 7's partial index
 * `idx_orchestration_v2_projection_threads_hidden` (S3 speedup). Eliminates redundant SQLite
 * queries on Cmd+K search keystrokes and shell index refreshes when no threads change.
 */
export function makeAtumHiddenThreadCache(
  sql: SqlClient.SqlClient,
  options?: { readonly ttlMs?: number; readonly now?: () => number },
): AtumHiddenThreadCacheShape {
  const ttlMs = options?.ttlMs ?? HIDDEN_CACHE_TTL_MS;
  const now = options?.now ?? Date.now;
  let revision = 0;
  let cached: { readonly ids: ReadonlySet<ThreadId>; readonly expiresAt: number } | undefined;

  const queryHiddenIds = sql<{ readonly thread_id: string }>`
    SELECT thread_id
    FROM orchestration_v2_projection_threads
    WHERE deleted_at IS NULL AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.hidden') END = 1
  `.pipe(
    Effect.map((rows) => new Set(rows.map((row) => ThreadId.make(row.thread_id)))),
    Effect.orDie,
  );

  return AtumHiddenThreadCache.of({
    getHiddenThreadIds: Effect.suspend(() => {
      const currentNow = now();
      if (cached !== undefined && currentNow < cached.expiresAt) {
        return Effect.succeed(cached.ids);
      }
      const generation = revision;
      return queryHiddenIds.pipe(
        Effect.tap((ids) =>
          Effect.sync(() => {
            if (generation === revision) cached = { ids, expiresAt: now() + ttlMs };
          }),
        ),
      );
    }),
    invalidate: Effect.sync(() => {
      revision++;
      cached = undefined;
    }),
  });
}

export const layer = Layer.effect(
  AtumHiddenThreadCache,
  Effect.map(SqlClient.SqlClient, (sql) => makeAtumHiddenThreadCache(sql)),
);
