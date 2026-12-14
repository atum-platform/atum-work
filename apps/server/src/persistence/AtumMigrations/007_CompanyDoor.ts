import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS atum_company_actions (
      key TEXT PRIMARY KEY NOT NULL,
      ticket_id TEXT NOT NULL,
      action_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      request_id TEXT,
      run_id TEXT,
      body_sha256 TEXT NOT NULL,
      command_id TEXT NOT NULL,
      state TEXT NOT NULL,
      outcome TEXT,
      actor_ref TEXT,
      actor_role TEXT,
      recorded_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_atum_company_actions_thread_request
      ON atum_company_actions (thread_id, request_id)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_atum_company_actions_ticket
      ON atum_company_actions (ticket_id)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_atum_company_actions_recorded_at
      ON atum_company_actions (recorded_at)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS atum_company_erased_members (
      member_ref TEXT PRIMARY KEY NOT NULL,
      erased_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS atum_company_request_resolvers (
      request_id TEXT PRIMARY KEY NOT NULL,
      thread_id TEXT NOT NULL,
      ticket_id TEXT NOT NULL,
      actor_ref TEXT,
      actor_role TEXT NOT NULL,
      decision TEXT NOT NULL,
      resolved_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_atum_company_request_resolvers_thread
      ON atum_company_request_resolvers (thread_id)
  `;
});
