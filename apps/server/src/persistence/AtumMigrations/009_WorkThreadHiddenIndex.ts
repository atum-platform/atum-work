import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Partial index for visible-thread queries (`hidden IS NOT 1`). The predicate reads the payload
 * only when it is valid JSON: a bare `json_extract` raises on a malformed row, which would fail
 * this migration and every later write of that row.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // Replaces the unguarded predicate a development build of this migration may have created.
  yield* sql`DROP INDEX IF EXISTS orchestration_v2_projection_threads_visible_idx`;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_threads_visible_idx
    ON orchestration_v2_projection_threads(project_id, updated_at)
    WHERE CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.hidden') END IS NOT 1
  `;
});
