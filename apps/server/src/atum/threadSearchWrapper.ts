import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as ThreadSearch from "../orchestration-v2/ThreadSearch.ts";

/** Wraps ThreadSearch to omit hidden threads using Migration 010's partial index. */
export const wrapThreadSearchForAtum = <E, R>(
  baseLayer: Layer.Layer<ThreadSearch.ThreadSearch, E, R>,
): Layer.Layer<ThreadSearch.ThreadSearch, E, R | SqlClient.SqlClient> =>
  Layer.effect(
    ThreadSearch.ThreadSearch,
    Effect.gen(function* () {
      const base = yield* ThreadSearch.ThreadSearch;
      const sql = yield* SqlClient.SqlClient;

      const listHiddenThreadIds = sql<{ readonly thread_id: string }>`
        SELECT thread_id
        FROM orchestration_v2_projection_threads
        WHERE CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.hidden') END = 1
      `.pipe(
        Effect.map((rows) => rows.map((row) => ThreadId.make(row.thread_id))),
        Effect.mapError(
          (cause) => new ThreadSearch.ThreadSearchError({ operation: "query", cause }),
        ),
      );

      return ThreadSearch.ThreadSearch.of({
        search: Effect.fn("ThreadSearch.atum.search")(function* (input) {
          const hidden = yield* listHiddenThreadIds;
          const result = yield* base.search(
            hidden.length === 0 || input.limit === undefined
              ? input
              : { ...input, limit: input.limit + hidden.length },
          );
          if (hidden.length === 0) return result;
          const hiddenSet = new Set<string>(hidden);
          const filtered = result.matches.filter((match) => !hiddenSet.has(match.threadId));
          const capped = input.limit === undefined ? filtered : filtered.slice(0, input.limit);
          return capped.length === result.matches.length
            ? result
            : { ...result, matches: capped };
        }),
        searchThreads: Effect.fn("ThreadSearch.atum.searchThreads")(function* (input) {
          const hidden = yield* listHiddenThreadIds;
          const result = yield* base.searchThreads(
            hidden.length === 0 || input.limit === undefined
              ? input
              : { ...input, limit: input.limit + hidden.length },
          );
          if (hidden.length === 0) return result;
          const hiddenSet = new Set<string>(hidden);
          const filtered = result.matches.filter((match) => !hiddenSet.has(match.threadId));
          const capped = input.limit === undefined ? filtered : filtered.slice(0, input.limit);
          return capped.length === result.matches.length
            ? result
            : { ...result, matches: capped };
        }),
        searchOlderSettled: Effect.fn("ThreadSearch.atum.searchOlderSettled")(function* (input) {
          const hidden = yield* listHiddenThreadIds;
          if (hidden.length === 0) {
            return yield* base.searchOlderSettled(input);
          }
          const hiddenSet = new Set<string>(hidden);
          const result = yield* base.searchOlderSettled({
            ...input,
            messageThreadIds: input.messageThreadIds.filter((id) => !hiddenSet.has(id)),
          });
          return result.filter((id) => !hiddenSet.has(id));
        }),
      });
    }),
  ).pipe(Layer.provide(baseLayer));
