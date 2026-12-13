import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS work_thread_view_state (
      thread_id TEXT PRIMARY KEY NOT NULL,
      revision INTEGER NOT NULL,
      state_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE TRIGGER IF NOT EXISTS trg_work_thread_view_state_delete_on_soft_delete
      AFTER UPDATE OF deleted_at ON orchestration_v2_projection_threads
      WHEN NEW.deleted_at IS NOT NULL
    BEGIN
      DELETE FROM work_thread_view_state WHERE thread_id = NEW.thread_id;
    END
  `;

  yield* sql`
    CREATE TRIGGER IF NOT EXISTS trg_work_thread_view_state_delete_on_hard_delete
      AFTER DELETE ON orchestration_v2_projection_threads
    BEGIN
      DELETE FROM work_thread_view_state WHERE thread_id = OLD.thread_id;
    END
  `;
});
