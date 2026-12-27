import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Partial SQLite index accelerating visible-thread queries (`hidden IS NOT 1`) on
 * `orchestration_v2_projection_threads` without changing upstream migrations.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_threads_visible_idx
    ON orchestration_v2_projection_threads(project_id, updated_at)
    WHERE json_extract(payload_json, '$.hidden') IS NOT 1
  `;
});
