import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS atum_phone_actions (
      key TEXT PRIMARY KEY NOT NULL,
      kind TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      request_id TEXT,
      body_sha256 TEXT NOT NULL,
      command_id TEXT NOT NULL,
      state TEXT NOT NULL,
      outcome TEXT,
      recorded_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_atum_phone_actions_thread_request
      ON atum_phone_actions (thread_id, request_id)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_atum_phone_actions_recorded_at
      ON atum_phone_actions (recorded_at)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS atum_phone_approval_evidence (
      request_id TEXT PRIMARY KEY NOT NULL,
      thread_id TEXT NOT NULL,
      canonical_json TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_atum_phone_approval_evidence_thread
      ON atum_phone_approval_evidence (thread_id)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS atum_phone_question_support (
      request_id TEXT PRIMARY KEY NOT NULL,
      thread_id TEXT NOT NULL,
      phone_answerable INTEGER NOT NULL,
      created_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_atum_phone_question_support_thread
      ON atum_phone_question_support (thread_id)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS atum_phone_owner_intake (
      thread_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      intake TEXT NOT NULL,
      recorded_at TEXT NOT NULL,
      PRIMARY KEY (thread_id, message_id)
    )
  `;
});
