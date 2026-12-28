import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** Wave 7 performance indexes for hidden threads (S1) and desktop peer bindings (S2). */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_atum_work_threads_hidden
    ON orchestration_v2_projection_threads (thread_id)
    WHERE CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.hidden') END = 1
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_atum_desktop_peer_bindings_active
    ON atum_desktop_peer_bindings (owner, target_device_id, expires_at)
    WHERE revoked_at IS NULL
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_atum_desktop_peer_bindings_expires
    ON atum_desktop_peer_bindings (expires_at)
  `;
});
