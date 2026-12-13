import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS work_file_write_log (
      thread_id TEXT NOT NULL,
      request_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('write', 'live')),
      path TEXT NOT NULL,
      base_sha256 TEXT,
      result_sha256 TEXT,
      temp_file_name TEXT,
      expected_version INTEGER,
      writer TEXT NOT NULL,
      state TEXT NOT NULL,
      live_request_ids TEXT,
      window_id TEXT,
      editor_instance_id TEXT,
      at TEXT NOT NULL,
      PRIMARY KEY (thread_id, request_id)
    )
  `;

  // Tracks the exact temporary path across both gaps with no prepared row. Never
  // recursively scan unrelated Code workspaces to discover an interrupted save.
  yield* sql`
    CREATE TABLE IF NOT EXISTS work_file_write_temps (
      thread_id TEXT NOT NULL,
      request_id TEXT NOT NULL,
      workspace_root TEXT NOT NULL,
      temp_path TEXT NOT NULL,
      reconciles TEXT,
      PRIMARY KEY (thread_id, request_id)
    )
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_work_file_write_log_thread_path_state
      ON work_file_write_log (thread_id, path, state)
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_work_file_write_log_kind_state
      ON work_file_write_log (kind, state)
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_work_file_write_log_thread_at
      ON work_file_write_log (thread_id, at)
  `;

  yield* sql`
    CREATE TRIGGER IF NOT EXISTS trg_work_file_write_log_delete_on_soft_delete
      AFTER UPDATE OF deleted_at ON orchestration_v2_projection_threads
      WHEN NEW.deleted_at IS NOT NULL
    BEGIN
      DELETE FROM work_file_write_log WHERE thread_id = NEW.thread_id;
    END
  `;

  yield* sql`
    CREATE TRIGGER IF NOT EXISTS trg_work_file_write_log_delete_on_hard_delete
      AFTER DELETE ON orchestration_v2_projection_threads
    BEGIN
      DELETE FROM work_file_write_log WHERE thread_id = OLD.thread_id;
    END
  `;
});
