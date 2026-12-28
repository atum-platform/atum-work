import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import * as ThreadSearch from "../orchestration-v2/ThreadSearch.ts";
import {
  AtumHiddenThreadCache,
  makeAtumHiddenThreadCache,
} from "./hiddenThreadCache.ts";

/**
 * Wraps ThreadSearch to omit hidden threads using the shared `AtumHiddenThreadCache` (S3),
 * eliminating per-keystroke SQLite queries on Cmd+K search.
 */
export const wrapThreadSearchForAtum = <E, R>(
  baseLayer: Layer.Layer<ThreadSearch.ThreadSearch, E, R>,
): Layer.Layer<ThreadSearch.ThreadSearch, E, R | SqlClient.SqlClient> =>
  Layer.effect(
    ThreadSearch.ThreadSearch,
    Effect.gen(function* () {
      const base = yield* ThreadSearch.ThreadSearch;
      const sql = yield* SqlClient.SqlClient;
      const cacheOpt = yield* Effect.serviceOption(AtumHiddenThreadCache);
      const hiddenCache = Option.getOrElse(cacheOpt, () => makeAtumHiddenThreadCache(sql));

      return ThreadSearch.ThreadSearch.of({
        search: Effect.fn("ThreadSearch.atum.search")(function* (input) {
          const hiddenSet = yield* hiddenCache.getHiddenThreadIds;
          const result = yield* base.search(
            hiddenSet.size === 0 || input.limit === undefined
              ? input
              : { ...input, limit: input.limit + hiddenSet.size },
          );
          if (hiddenSet.size === 0) return result;
          const filtered = result.matches.filter((match) => !hiddenSet.has(match.threadId));
          const capped = input.limit === undefined ? filtered : filtered.slice(0, input.limit);
          return capped.length === result.matches.length
            ? result
            : { ...result, matches: capped };
        }),
        searchThreads: Effect.fn("ThreadSearch.atum.searchThreads")(function* (input) {
          const hiddenSet = yield* hiddenCache.getHiddenThreadIds;
          const result = yield* base.searchThreads(
            hiddenSet.size === 0 || input.limit === undefined
              ? input
              : { ...input, limit: input.limit + hiddenSet.size },
          );
          if (hiddenSet.size === 0) return result;
          const filtered = result.matches.filter((match) => !hiddenSet.has(match.threadId));
          const capped = input.limit === undefined ? filtered : filtered.slice(0, input.limit);
          return capped.length === result.matches.length
            ? result
            : { ...result, matches: capped };
        }),
        searchOlderSettled: Effect.fn("ThreadSearch.atum.searchOlderSettled")(function* (input) {
          const hiddenSet = yield* hiddenCache.getHiddenThreadIds;
          if (hiddenSet.size === 0) {
            return yield* base.searchOlderSettled(input);
          }
          const result = yield* base.searchOlderSettled({
            ...input,
            messageThreadIds: input.messageThreadIds.filter((id) => !hiddenSet.has(id)),
          });
          return result.filter((id) => !hiddenSet.has(id));
        }),
      });
    }),
  ).pipe(Layer.provide(baseLayer));
