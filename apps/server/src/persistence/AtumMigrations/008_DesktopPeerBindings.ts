import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // The assertion id is the key, so an assertion can never mint a second grant.
  yield* sql`
    CREATE TABLE IF NOT EXISTS atum_desktop_peer_bindings (
      assertion_id TEXT PRIMARY KEY NOT NULL,
      grant_id TEXT NOT NULL UNIQUE,
      session_id TEXT UNIQUE,
      owner TEXT NOT NULL,
      caller_kind TEXT NOT NULL CHECK (caller_kind IN ('desktop', 'mobile')),
      caller_id TEXT NOT NULL,
      caller_enrollment_epoch INTEGER NOT NULL,
      mobile_session_ref TEXT,
      target_device_id TEXT NOT NULL,
      target_enrollment_epoch INTEGER NOT NULL,
      target_route_epoch INTEGER NOT NULL,
      target_environment_id TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      revoked_at INTEGER,
      revoke_reason TEXT,
      CHECK (
        (caller_kind = 'mobile' AND caller_enrollment_epoch = 0 AND mobile_session_ref IS NOT NULL)
        OR (caller_kind = 'desktop' AND caller_enrollment_epoch > 0 AND mobile_session_ref IS NULL)
      )
    )
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS atum_desktop_peer_threads (
      thread_id TEXT PRIMARY KEY NOT NULL,
      created_at INTEGER NOT NULL
    )
  `;
});
