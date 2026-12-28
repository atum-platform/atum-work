import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Wave 8 (P1-6): Clean up orphaned `work_file_write_temps` rows, install soft/hard thread delete
 * triggers matching `work_file_write_log`, and index `atum_company_actions (thread_id, state)`.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    DELETE FROM work_file_write_temps
    WHERE thread_id NOT IN (
      SELECT thread_id
      FROM orchestration_v2_projection_threads
      WHERE deleted_at IS NULL
    )
  `;

  yield* sql`
    CREATE TRIGGER IF NOT EXISTS trg_work_file_write_temps_delete_on_soft_delete
      AFTER UPDATE OF deleted_at ON orchestration_v2_projection_threads
      WHEN NEW.deleted_at IS NOT NULL
    BEGIN
      DELETE FROM work_file_write_temps WHERE thread_id = NEW.thread_id;
    END
  `;

  yield* sql`
    CREATE TRIGGER IF NOT EXISTS trg_work_file_write_temps_delete_on_hard_delete
      AFTER DELETE ON orchestration_v2_projection_threads
    BEGIN
      DELETE FROM work_file_write_temps WHERE thread_id = OLD.thread_id;
    END
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_atum_company_actions_thread_state
      ON atum_company_actions (thread_id, state)
  `;
});
