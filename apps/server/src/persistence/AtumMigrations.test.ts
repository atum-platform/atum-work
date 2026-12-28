// oxlint-disable effecttsgo/node-builtin-import -- Reads on-disk SQLite bytes and computes SHA-256 checksums for migration proof tests.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as EffectNodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import { runServicePreflight } from "../cloud/servicePreflight.ts";
import { SERVICE_LAUNCHER_PROTOCOL } from "../cloud/serviceProtocol.ts";
import { hiddenOutsideWorkThreads } from "../atum/mcpInvocationHelpers.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import AtumMigration0001 from "./AtumMigrations/001_NativeForwardConsent.ts";
import AtumMigration0002 from "./AtumMigrations/002_WorkPresentation.ts";
import AtumMigration0003 from "./AtumMigrations/003_McpLaunchReceipts.ts";
import { ATUM_MIGRATIONS_TABLE, atumMigrationManifest } from "./AtumMigrations/AtumMigrations.ts";
import { hasPendingMigrations, migrationManifest, runMigrations } from "./Migrations.ts";
import { layerFromPath } from "./Sqlite.ts";

const LEGACY_TIMESTAMPS = {
  111: "2026-12-01 01:00:00",
  112: "2026-12-02 02:00:00",
  113: "2026-12-03 03:00:00",
} as const;

type SchemaSnapshot = {
  readonly tables: Record<string, ReadonlyArray<string>>;
  readonly indexes: ReadonlyArray<string>;
  readonly triggers: ReadonlyArray<string>;
};

const normalizeSql = (sqlText: string): string => sqlText.replace(/\s+/g, " ").trim();

const captureSchemaSnapshot = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tableRows = yield* sql<{ readonly name: string }>`
    SELECT name
    FROM sqlite_master
    WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
    ORDER BY name
  `;
  const tables: Record<string, ReadonlyArray<string>> = {};
  for (const { name } of tableRows) {
    const columns = yield* sql<{
      readonly name: string;
      readonly type: string;
      readonly notnull: number;
      readonly dflt_value: string | null;
      readonly pk: number;
    }>`PRAGMA table_info(${sql(name)})`;
    tables[name] = columns
      .map((col) => `${col.name}|${col.type}|${col.notnull}|${col.dflt_value ?? "NULL"}|${col.pk}`)
      .toSorted();
  }
  const indexRows = yield* sql<{ readonly name: string; readonly sql: string | null }>`
    SELECT name, sql
    FROM sqlite_master
    WHERE type = 'index' AND sql IS NOT NULL
    ORDER BY name
  `;
  const triggerRows = yield* sql<{ readonly name: string; readonly sql: string | null }>`
    SELECT name, sql
    FROM sqlite_master
    WHERE type = 'trigger' AND sql IS NOT NULL
    ORDER BY name
  `;
  return {
    tables,
    indexes: indexRows.map((row) => `${row.name}:${normalizeSql(row.sql ?? "")}`),
    triggers: triggerRows.map((row) => `${row.name}:${normalizeSql(row.sql ?? "")}`),
  } satisfies SchemaSnapshot;
});

const UPSTREAM_ROW_MUTATION_EXEMPTIONS: ReadonlySet<string> = new Set([
  // Upstream v0.1.15 migrations 113, 120, 130, 133 intentionally mutate rows in these tables:
  // 113: clears input_json on skipped workflow_runs
  "workflow_runs",
  // 120: clears transient reachability errors on peer_environment_links
  "peer_environment_links",
  // 130: rebuilds FTS5 message search index tables
  "orchestration_v2_message_search",
  "orchestration_v2_message_search_config",
  "orchestration_v2_message_search_data",
  "orchestration_v2_message_search_docsize",
  "orchestration_v2_message_search_idx",
  // 133: strips unserved dynamic_tool image bytes
  "orchestration_v2_projection_turn_items",
]);

const captureDataChecksums = (
  preUpgradeColumnsByTable?: Readonly<Record<string, ReadonlyArray<string>>>,
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const tableNames =
      preUpgradeColumnsByTable !== undefined
        ? Object.keys(preUpgradeColumnsByTable).toSorted()
        : (yield* sql<{ readonly name: string }>`
            SELECT name
            FROM sqlite_master
            WHERE type = 'table'
              AND name NOT LIKE 'sqlite_%'
              AND name NOT IN ('effect_sql_migrations', 'atum_sql_migrations')
            ORDER BY name
          `).map((row) => row.name);
    const checksums: Record<
      string,
      { readonly count: number; readonly sha256: string; readonly columns: ReadonlyArray<string> }
    > = {};
    for (const name of tableNames) {
      const columns =
        preUpgradeColumnsByTable?.[name] ??
        (yield* sql<{ readonly name: string }>`PRAGMA table_info(${sql(name)})`)
          .map((col) => col.name)
          .toSorted();
      const rows = yield* sql`SELECT * FROM ${sql(name)}`;
      const canonicalRows = rows
        .map((row) => {
          const record = row as Record<string, unknown>;
          const sortedEntries = columns.map((key) => [key, record[key]]);
          return JSON.stringify(sortedEntries);
        })
        .toSorted();
      const hash = NodeCrypto.createHash("sha256");
      for (const serialized of canonicalRows) {
        hash.update(serialized);
        hash.update("\n");
      }
      checksums[name] = { count: rows.length, sha256: hash.digest("hex"), columns };
    }
    return checksums;
  });

const readUpstreamLedger = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    readonly migration_id: number;
    readonly name: string;
    readonly created_at: string;
  }>`SELECT migration_id, name, created_at FROM effect_sql_migrations ORDER BY migration_id`;
  return rows;
});

const readAtumLedger = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    readonly migration_id: number;
    readonly name: string;
    readonly created_at: string;
  }>`SELECT migration_id, name, created_at FROM ${sql(ATUM_MIGRATIONS_TABLE)} ORDER BY migration_id`;
  return rows;
});

const readTotalChanges = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ readonly changes: number }>`SELECT total_changes() AS changes`;
  return row?.changes ?? 0;
});

const seedLegacyForkDatabase = (throughLegacyId: 111 | 112 | 113) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 110 });

    const legacyRecord: Record<
      string,
      Effect.Effect<void, SqlError.SqlError, SqlClient.SqlClient>
    > = {
      "111_NativeForwardConsent": AtumMigration0001,
    };
    if (throughLegacyId >= 112) {
      legacyRecord["112_WorkPresentation"] = AtumMigration0002;
    }
    if (throughLegacyId >= 113) {
      legacyRecord["113_McpLaunchReceipts"] = AtumMigration0003;
    }

    yield* Migrator.make({})({
      loader: Migrator.fromRecord(legacyRecord),
    });

    for (const id of [111, 112, 113] as const) {
      if (id <= throughLegacyId) {
        yield* sql`
          UPDATE effect_sql_migrations
          SET created_at = ${LEGACY_TIMESTAMPS[id]}
          WHERE migration_id = ${id}
        `;
      }
    }
  });

const seedPopulatedLegacyData = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // 3 threads with orchestration_events + V2 thread projections
  for (const idx of [1, 2, 3]) {
    const threadId = `thread-legacy-${idx}`;
    yield* sql`
      INSERT INTO orchestration_events (
        event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
        command_id, causation_event_id, correlation_id, actor_kind, payload_json, metadata_json
      )
      VALUES (
        ${`evt-legacy-${idx}`}, 'thread', ${threadId}, 0, 'thread.created', '2026-12-01T10:00:00.000Z',
        ${`cmd-legacy-${idx}`}, NULL, ${`corr-legacy-${idx}`}, 'client',
        ${JSON.stringify({ threadId, title: `Legacy Thread ${idx}` })}, '{}'
      )
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
        active_provider_thread_id, created_at, updated_at, archived_at, deleted_at, payload_json
      )
      VALUES (
        ${threadId}, 'project-work-1', ${`Legacy Thread ${idx}`}, 'codex', 'full-access', 'default',
        ${`prov-thread-${idx}`}, '2026-12-01T10:00:00.000Z', '2026-12-02T12:00:00.000Z',
        NULL, NULL, ${JSON.stringify({ id: threadId, title: `Legacy Thread ${idx}` })}
      )
    `;
  }

  // work_thread_presentation with non-zero epoch and agent_instructions
  yield* sql`
    INSERT INTO work_thread_presentation (thread_id, epoch, agent_instructions)
    VALUES ('thread-legacy-1', 2, 'Keep the deck concise and preserve slide order.')
  `;

  // 2 mcp_launch_receipts
  for (const idx of [1, 2]) {
    yield* sql`
      INSERT INTO mcp_launch_receipts (
        principal_scope, client_request_id, request_fingerprint, command_id,
        thread_id, message_id, project_id, run_id, created_at, expires_at
      )
      VALUES (
        'owner_dm:user-1', ${`req-legacy-${idx}`}, ${`fp-${idx}`}, ${`cmd-launch-${idx}`},
        ${`thread-legacy-${idx}`}, ${`msg-legacy-${idx}`}, 'project-work-1',
        ${`run-legacy-${idx}`}, 1796100000000, 1796199999000
      )
    `;
  }

  // auth_sessions with native_forward_consent set
  yield* sql`
    INSERT INTO auth_sessions (
      session_id, subject, scopes, method, issued_at, expires_at, revoked_at, native_forward_consent
    )
    VALUES (
      'sess-legacy-1', 'owner-1', '["*"]', 'bearer-session-token',
      '2026-12-01T00:00:00.000Z', '2027-12-01T00:00:00.000Z', NULL,
      '{"granted":true,"grantedAt":"2026-12-01T00:00:00.000Z"}'
    )
  `;
});

const extractBadStateMessage = <A, E>(exit: Exit.Exit<A, E>): string => {
  if (!Exit.isFailure(exit)) {
    assert.fail("Expected migration run to fail with BadState");
  }
  const failure = Cause.findErrorOption(exit.cause);
  if (!Option.isSome(failure)) {
    assert.fail("Expected failure cause to contain a MigrationError");
  }
  const error = failure.value;
  assert.instanceOf(error, Migrator.MigrationError);
  assert.strictEqual(error.kind, "BadState");
  return error.message;
};

describe("AtumMigrations", () => {
  it.effect("fresh database runs upstream and Atum ledgers completely and is idempotent", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.isTrue(yield* hasPendingMigrations());

      yield* runMigrations();

      assert.isFalse(yield* hasPendingMigrations());
      assert.deepStrictEqual(
        (yield* readUpstreamLedger).map((row) => [row.migration_id, row.name] as const),
        migrationManifest,
      );
      assert.deepStrictEqual(
        (yield* readAtumLedger).map((row) => [row.migration_id, row.name] as const),
        atumMigrationManifest,
      );

      const authColumns = yield* sql<{ readonly name: string }>`PRAGMA table_info(auth_sessions)`;
      assert.isTrue(authColumns.some((col) => col.name === "native_forward_consent"));

      const atumTables = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master
        WHERE type = 'table' AND name IN (
          'atum_phone_actions',
          'atum_phone_approval_evidence',
          'atum_phone_owner_intake',
          'atum_phone_question_support',
          'mcp_launch_receipts',
          'work_thread_presentation'
        )
        ORDER BY name
      `;
      assert.deepStrictEqual(
        atumTables.map((row) => row.name),
        [
          "atum_phone_actions",
          "atum_phone_approval_evidence",
          "atum_phone_owner_intake",
          "atum_phone_question_support",
          "mcp_launch_receipts",
          "work_thread_presentation",
        ],
      );

      const beforeChanges = yield* readTotalChanges;
      yield* sql`PRAGMA query_only = ON`;
      assert.deepStrictEqual(yield* runMigrations(), []);
      assert.strictEqual(yield* readTotalChanges, beforeChanges);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "reconciles a populated pre-upgrade database preserving rows, timestamps, schema parity, integrity, and idempotency",
    () =>
      Effect.gen(function* () {
        const freshSchema = yield* Effect.gen(function* () {
          yield* runMigrations();
          return yield* captureSchemaSnapshot;
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" })));

        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* seedLegacyForkDatabase(113);
          yield* seedPopulatedLegacyData;

          assert.isTrue(yield* hasPendingMigrations());
          const checksumsBefore = yield* captureDataChecksums();
          const preUpgradeColumns = Object.fromEntries(
            Object.entries(checksumsBefore).map(([table, info]) => [table, info.columns]),
          );

          yield* runMigrations();

          assert.isFalse(yield* hasPendingMigrations());
          assert.strictEqual(migrationManifest.at(-1)?.[0], 164);
          assert.deepStrictEqual(
            (yield* readUpstreamLedger).map((row) => [row.migration_id, row.name] as const),
            migrationManifest,
          );
          const atumLedger = yield* readAtumLedger;
          assert.deepStrictEqual(
            atumLedger.map((row) => [row.migration_id, row.name] as const),
            atumMigrationManifest,
          );
          assert.deepStrictEqual(atumLedger.slice(0, 3), [
            {
              migration_id: 1,
              name: "NativeForwardConsent",
              created_at: LEGACY_TIMESTAMPS[111],
            },
            {
              migration_id: 2,
              name: "WorkPresentation",
              created_at: LEGACY_TIMESTAMPS[112],
            },
            {
              migration_id: 3,
              name: "McpLaunchReceipts",
              created_at: LEGACY_TIMESTAMPS[113],
            },
          ]);

          // Schema parity against fresh DB (tables, columns as sets, indexes, triggers)
          const migratedSchema = yield* captureSchemaSnapshot;
          assert.deepStrictEqual(migratedSchema, freshSchema);

          // Every pre-upgrade table's row count and pre-upgrade column checksum is unchanged
          // (only tables documented in UPSTREAM_ROW_MUTATION_EXEMPTIONS may be mutated by 111..133).
          const checksumsAfter = yield* captureDataChecksums(preUpgradeColumns);
          for (const [table, before] of Object.entries(checksumsBefore)) {
            if (UPSTREAM_ROW_MUTATION_EXEMPTIONS.has(table)) continue;
            assert.deepStrictEqual(
              checksumsAfter[table],
              before,
              `pre-upgrade table ${table} row count/checksum must be preserved`,
            );
          }
          assert.strictEqual(checksumsAfter["orchestration_v2_projection_threads"]?.count, 3);
          assert.strictEqual(checksumsAfter["orchestration_events"]?.count, 3);
          assert.strictEqual(checksumsAfter["work_thread_presentation"]?.count, 1);
          assert.strictEqual(checksumsAfter["mcp_launch_receipts"]?.count, 2);
          assert.strictEqual(checksumsAfter["auth_sessions"]?.count, 1);
          assert.deepStrictEqual(
            yield* sql`SELECT thread_id, epoch, agent_instructions FROM work_thread_presentation`,
            [
              {
                thread_id: "thread-legacy-1",
                epoch: 2,
                agent_instructions: "Keep the deck concise and preserve slide order.",
              },
            ],
          );

          // §3.5 P-4: upgraded pre-upgrade Work thread preserves non-zero epoch & Work tool visibility,
          // while a Code/pre-Work thread (epoch 0) keeps Work-only tools hidden.
          yield* sql`
            INSERT INTO work_thread_presentation (thread_id, epoch, agent_instructions)
            VALUES ('thread-legacy-2', 0, NULL)
          `;
          const projections = yield* ProjectionStore.ProjectionStoreV2.pipe(
            Effect.provide(ProjectionStore.layer.pipe(Layer.provide(EffectNodeCrypto.layer))),
          );
          const upgradedWork = yield* projections.snapshotWorkPresentation(
            ThreadId.make("thread-legacy-1"),
            "Fresh Work instructions",
            "Legacy Code instructions",
            1,
            null,
          );
          assert.strictEqual(upgradedWork.epoch, 2);
          assert.strictEqual(
            upgradedWork.agentInstructions,
            "Keep the deck concise and preserve slide order.",
          );
          const upgradedCode = yield* projections.snapshotWorkPresentation(
            ThreadId.make("thread-legacy-2"),
            "Fresh Work instructions",
            "Legacy Code instructions",
            1,
            null,
          );
          assert.strictEqual(upgradedCode.epoch, 0);
          assert.strictEqual(upgradedCode.agentInstructions, "Legacy Code instructions");

          const checkVisibility = (workPresentation: boolean) =>
            Effect.sync(() => hiddenOutsideWorkThreads()).pipe(
              Effect.provideService(McpInvocationContext.McpInvocationContext, {
                environmentId: EnvironmentId.make("env-upgrade-p4"),
                requestNamespace: "ns-upgrade-p4",
                thread: {
                  threadId: ThreadId.make(workPresentation ? "thread-legacy-1" : "thread-legacy-2"),
                  providerSessionId: "ps-upgrade-p4",
                  providerInstanceId: ProviderInstanceId.make("codex"),
                  workPresentation,
                } as McpInvocationContext.McpThreadCaller,
                client: undefined,
                capabilities: new Set(["orchestration"] as const),
                issuedAt: 1,
              }),
            );
          assert.isTrue(yield* checkVisibility(upgradedWork.epoch > 0));
          assert.isFalse(yield* checkVisibility(upgradedCode.epoch > 0));

          // PRAGMA integrity_check & foreign_key_check are clean
          assert.deepStrictEqual(yield* sql`PRAGMA integrity_check`, [{ integrity_check: "ok" }]);
          assert.deepStrictEqual(yield* sql`PRAGMA foreign_key_check`, []);

          // Second run writes nothing (total_changes unchanged) and works read-only
          const changesBeforeSecondRun = yield* readTotalChanges;
          assert.deepStrictEqual(yield* runMigrations(), []);
          assert.strictEqual(yield* readTotalChanges, changesBeforeSecondRun);
          yield* sql`PRAGMA query_only = ON`;
          assert.deepStrictEqual(yield* runMigrations(), []);
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" })));
      }),
  );

  it.effect("reconciles partial fork history (111 only) and runs Atum 2 and 3", () =>
    Effect.gen(function* () {
      const freshSchema = yield* Effect.gen(function* () {
        yield* runMigrations();
        return yield* captureSchemaSnapshot;
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" })));

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* seedLegacyForkDatabase(111);
        yield* sql`
          INSERT INTO auth_sessions (
            session_id, subject, scopes, method, issued_at, expires_at, revoked_at, native_forward_consent
          )
          VALUES (
            'sess-partial-111', 'owner-1', '["*"]', 'bearer-session-token',
            '2026-12-01T00:00:00.000Z', '2027-12-01T00:00:00.000Z', NULL,
            '{"granted":true}'
          )
        `;
        yield* sql`
          INSERT INTO orchestration_v2_projection_provider_threads (
            thread_id, provider, provider_thread_id, status, updated_at, payload_json
          )
          VALUES ('thread-backfill', 'codex', 'prov-1', 'active', '2026-12-01T00:00:00.000Z', '{}')
        `;

        assert.isTrue(yield* hasPendingMigrations());
        yield* runMigrations();

        assert.isFalse(yield* hasPendingMigrations());
        assert.deepStrictEqual(
          (yield* readUpstreamLedger).map((row) => [row.migration_id, row.name] as const),
          migrationManifest,
        );
        const atumLedger = yield* readAtumLedger;
        assert.deepStrictEqual(
          atumLedger.map((row) => [row.migration_id, row.name] as const),
          atumMigrationManifest,
        );
        assert.strictEqual(atumLedger[0]?.created_at, LEGACY_TIMESTAMPS[111]);
        assert.deepStrictEqual(yield* captureSchemaSnapshot, freshSchema);

        // Migration 2 back-filled existing provider threads with epoch 0
        assert.deepStrictEqual(yield* sql`SELECT thread_id, epoch FROM work_thread_presentation`, [
          { thread_id: "thread-backfill", epoch: 0 },
        ]);
        assert.deepStrictEqual(
          yield* sql`SELECT native_forward_consent FROM auth_sessions WHERE session_id = 'sess-partial-111'`,
          [{ native_forward_consent: '{"granted":true}' }],
        );

        const changesBefore = yield* readTotalChanges;
        assert.deepStrictEqual(yield* runMigrations(), []);
        assert.strictEqual(yield* readTotalChanges, changesBefore);
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" })));
    }),
  );

  it.effect("reconciles partial fork history (111 and 112) and runs Atum 3", () =>
    Effect.gen(function* () {
      const freshSchema = yield* Effect.gen(function* () {
        yield* runMigrations();
        return yield* captureSchemaSnapshot;
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" })));

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* seedLegacyForkDatabase(112);
        yield* sql`
          INSERT INTO work_thread_presentation (thread_id, epoch, agent_instructions)
          VALUES ('thread-partial-112', 3, 'Preserve my instructions')
        `;

        assert.isTrue(yield* hasPendingMigrations());
        yield* runMigrations();

        assert.isFalse(yield* hasPendingMigrations());
        const atumLedger = yield* readAtumLedger;
        assert.deepStrictEqual(
          atumLedger.map((row) => [row.migration_id, row.name] as const),
          atumMigrationManifest,
        );
        assert.strictEqual(atumLedger[0]?.created_at, LEGACY_TIMESTAMPS[111]);
        assert.strictEqual(atumLedger[1]?.created_at, LEGACY_TIMESTAMPS[112]);
        assert.deepStrictEqual(yield* captureSchemaSnapshot, freshSchema);
        assert.deepStrictEqual(
          yield* sql`SELECT thread_id, epoch, agent_instructions FROM work_thread_presentation`,
          [
            {
              thread_id: "thread-partial-112",
              epoch: 3,
              agent_instructions: "Preserve my instructions",
            },
          ],
        );

        const changesBefore = yield* readTotalChanges;
        assert.deepStrictEqual(yield* runMigrations(), []);
        assert.strictEqual(yield* readTotalChanges, changesBefore);
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" })));
    }),
  );

  it.effect(
    "rolls back reconcile transaction cleanly on mid-reconcile crash and succeeds on retry",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* seedLegacyForkDatabase(113);
        yield* seedPopulatedLegacyData;

        yield* sql`
        CREATE TRIGGER fail_atum_reconcile BEFORE DELETE ON effect_sql_migrations
        WHEN OLD.migration_id = 112
        BEGIN SELECT RAISE(ABORT, 'injected mid-reconcile crash'); END
      `;

        const failed = yield* Effect.exit(runMigrations());
        assert.isTrue(Exit.isFailure(failed));

        // Transaction rolled back: fork rows remain in effect_sql_migrations and atum_sql_migrations was not left behind
        assert.deepStrictEqual(
          yield* sql`
          SELECT migration_id, name FROM effect_sql_migrations
          WHERE migration_id >= 111 ORDER BY migration_id
        `,
          [
            { migration_id: 111, name: "NativeForwardConsent" },
            { migration_id: 112, name: "WorkPresentation" },
            { migration_id: 113, name: "McpLaunchReceipts" },
          ],
        );
        assert.deepStrictEqual(
          yield* sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ${ATUM_MIGRATIONS_TABLE}`,
          [],
        );

        yield* sql`DROP TRIGGER fail_atum_reconcile`;
        yield* runMigrations();

        assert.deepStrictEqual(
          (yield* readAtumLedger).map((row) => [row.migration_id, row.name] as const),
          atumMigrationManifest,
        );
        const changesBefore = yield* readTotalChanges;
        assert.deepStrictEqual(yield* runMigrations(), []);
        assert.strictEqual(yield* readTotalChanges, changesBefore);
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "is idempotent when re-run after reconcile already committed or when atum_sql_migrations already holds row 1",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* seedLegacyForkDatabase(111);
        // Simulate a partial prior reconcile that already recorded Atum 1 with an earlier timestamp.
        yield* sql`
          CREATE TABLE atum_sql_migrations (
            migration_id integer PRIMARY KEY NOT NULL,
            created_at datetime NOT NULL DEFAULT current_timestamp,
            name VARCHAR(255) NOT NULL
          )
        `;
        yield* sql`
          INSERT INTO atum_sql_migrations (migration_id, created_at, name)
          VALUES (1, '2026-11-30 00:00:00', 'NativeForwardConsent')
        `;

        yield* runMigrations();

        const atumLedger = yield* readAtumLedger;
        assert.deepStrictEqual(
          atumLedger.map((row) => [row.migration_id, row.name] as const),
          atumMigrationManifest,
        );
        // INSERT OR IGNORE preserved the existing Atum ledger timestamp and deleted legacy row 111
        assert.strictEqual(atumLedger[0]?.created_at, "2026-11-30 00:00:00");
        assert.deepStrictEqual(
          (yield* readUpstreamLedger).map((row) => [row.migration_id, row.name] as const),
          migrationManifest,
        );
        const changesBefore = yield* readTotalChanges;
        assert.deepStrictEqual(yield* runMigrations(), []);
        assert.strictEqual(yield* readTotalChanges, changesBefore);
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "treats a stock T3 database with upstream names at 111-113 and no Atum ledger as a reconcile no-op and runs Atum 1-3",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: 113 });
        yield* sql`
          UPDATE effect_sql_migrations SET created_at = '2026-12-08 10:00:00' WHERE migration_id = 111
        `;
        yield* sql`
          UPDATE effect_sql_migrations SET created_at = '2026-12-08 10:00:01' WHERE migration_id = 112
        `;
        yield* sql`
          UPDATE effect_sql_migrations SET created_at = '2026-12-08 10:00:02' WHERE migration_id = 113
        `;

        assert.isTrue(yield* hasPendingMigrations());
        yield* runMigrations();

        assert.isFalse(yield* hasPendingMigrations());
        // Upstream rows 111-113 remain untouched and 114-133 ran cleanly
        assert.deepStrictEqual(
          yield* sql`
            SELECT migration_id, name, created_at FROM effect_sql_migrations
            WHERE migration_id BETWEEN 111 AND 113 ORDER BY migration_id
          `,
          [
            {
              migration_id: 111,
              name: "SupersededRunAttemptIndex",
              created_at: "2026-12-08 10:00:00",
            },
            {
              migration_id: 112,
              name: "LayoutCommandApprovals",
              created_at: "2026-12-08 10:00:01",
            },
            {
              migration_id: 113,
              name: "WorkflowSkippedRuns",
              created_at: "2026-12-08 10:00:02",
            },
          ],
        );
        assert.deepStrictEqual(
          (yield* readUpstreamLedger).map((row) => [row.migration_id, row.name] as const),
          migrationManifest,
        );
        // Atum 1-3 ran cleanly
        assert.deepStrictEqual(
          (yield* readAtumLedger).map((row) => [row.migration_id, row.name] as const),
          atumMigrationManifest,
        );
        const authColumns = yield* sql<{ readonly name: string }>`PRAGMA table_info(auth_sessions)`;
        assert.isTrue(authColumns.some((col) => col.name === "native_forward_consent"));

        const changesBefore = yield* readTotalChanges;
        assert.deepStrictEqual(yield* runMigrations(), []);
        assert.strictEqual(yield* readTotalChanges, changesBefore);
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "rejects invalid histories (unknown name at 112; fork row beside row at 120; mixed fork/upstream; non-contiguous fork) with BadState and leaves the database file byte-identical",
    () =>
      Effect.gen(function* () {
        const cases: ReadonlyArray<{
          readonly label: string;
          readonly seed: Effect.Effect<
            void,
            SqlError.SqlError | Migrator.MigrationError,
            SqlClient.SqlClient
          >;
          readonly expectedTokens: ReadonlyArray<string>;
        }> = [
          {
            label: "unknown-at-112",
            seed: Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              yield* runMigrations({ toMigrationInclusive: 110 });
              yield* sql`
                INSERT INTO effect_sql_migrations (migration_id, name)
                VALUES (112, 'UnknownThirdPartyMigration')
              `;
            }),
            expectedTokens: ["112_UnknownThirdPartyMigration"],
          },
          {
            label: "fork-beside-120",
            seed: Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              yield* seedLegacyForkDatabase(111);
              yield* sql`
                INSERT INTO effect_sql_migrations (migration_id, name)
                VALUES (120, 'PeerLinkReachabilityErrors')
              `;
            }),
            expectedTokens: ["111_NativeForwardConsent", "120_PeerLinkReachabilityErrors"],
          },
          {
            label: "mixed-fork-and-upstream",
            seed: Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              yield* seedLegacyForkDatabase(111);
              yield* sql`
                INSERT INTO effect_sql_migrations (migration_id, name)
                VALUES (112, 'LayoutCommandApprovals')
              `;
            }),
            expectedTokens: ["111_NativeForwardConsent", "112_LayoutCommandApprovals"],
          },
          {
            label: "non-contiguous-fork-112",
            seed: Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              yield* runMigrations({ toMigrationInclusive: 110 });
              yield* sql`
                INSERT INTO effect_sql_migrations (migration_id, name)
                VALUES (112, 'WorkPresentation')
              `;
            }),
            expectedTokens: ["112_WorkPresentation", "111_NativeForwardConsent"],
          },
        ];

        const tempDir = NodeFS.mkdtempSync(
          NodePath.join(NodeOS.tmpdir(), "atum-migrations-invalid-"),
        );
        yield* Effect.gen(function* () {
          for (const testCase of cases) {
            const dbPath = NodePath.join(tempDir, `${testCase.label}.sqlite`);
            yield* testCase.seed.pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));

            const bytesBefore = NodeFS.readFileSync(dbPath);
            const exit = yield* Effect.exit(runMigrations()).pipe(
              Effect.provide(NodeSqliteClient.layer({ filename: dbPath })),
            );

            const message = extractBadStateMessage(exit);
            for (const token of testCase.expectedTokens) {
              assert.include(message, token, `case ${testCase.label} must name ${token}`);
            }

            const bytesAfter = NodeFS.readFileSync(dbPath);
            assert.isTrue(
              bytesBefore.equals(bytesAfter),
              `case ${testCase.label} must leave database file byte-identical`,
            );
            assert.isFalse(NodeFS.existsSync(`${dbPath}-wal`));
            assert.isFalse(NodeFS.existsSync(`${dbPath}-shm`));
          }
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => NodeFS.rmSync(tempDir, { recursive: true, force: true })),
          ),
        );
      }),
  );

  it.effect(
    "preserves DELETE-mode bytes, avoids mutating legacy 111 on upstream mismatch, and rejects conflicting atum_sql_migrations names through production Sqlite startup",
    () =>
      Effect.gen(function* () {
        const tempDir = NodeFS.mkdtempSync(
          NodePath.join(NodeOS.tmpdir(), "atum-migrations-sqlite-startup-"),
        );
        yield* Effect.gen(function* () {
          // Case 1 (P1a): DELETE-mode DB with unknown ID 112 stays byte-identical through layerFromPath
          const unknownPath = NodePath.join(tempDir, "delete-unknown-112.sqlite");
          yield* Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`PRAGMA journal_mode = DELETE`;
            yield* runMigrations({ toMigrationInclusive: 110 });
            yield* sql`
              INSERT INTO effect_sql_migrations (migration_id, name)
              VALUES (112, 'UnknownStartupMigration')
            `;
          }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: unknownPath })));

          const unknownBytesBefore = NodeFS.readFileSync(unknownPath);
          const unknownExit = yield* Effect.exit(
            Effect.void.pipe(
              Effect.provide(layerFromPath(unknownPath).pipe(Layer.provide(NodeServices.layer))),
            ),
          );
          assert.include(extractBadStateMessage(unknownExit), "112_UnknownStartupMigration");
          assert.isTrue(
            unknownBytesBefore.equals(NodeFS.readFileSync(unknownPath)),
            "DELETE-mode DB with unknown 112 must remain byte-identical through Sqlite startup",
          );
          assert.isFalse(NodeFS.existsSync(`${unknownPath}-wal`));
          assert.isFalse(NodeFS.existsSync(`${unknownPath}-shm`));

          // Case 2 (P1b): WAL DB with valid legacy 111 + incompatible upstream row 92 must not reconcile 111
          const badUpstreamPath = NodePath.join(tempDir, "wal-legacy-111-bad-92.sqlite");
          yield* Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`PRAGMA journal_mode = WAL`;
            yield* seedLegacyForkDatabase(111);
            yield* sql`
              UPDATE effect_sql_migrations
              SET name = 'WrongUpstreamMigration92'
              WHERE migration_id = 92
            `;
          }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: badUpstreamPath })));

          const badUpstreamExit = yield* Effect.exit(
            Effect.void.pipe(
              Effect.provide(
                layerFromPath(badUpstreamPath).pipe(Layer.provide(NodeServices.layer)),
              ),
            ),
          );
          assert.include(extractBadStateMessage(badUpstreamExit), "92_");

          yield* Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const legacyRows = yield* sql`
              SELECT migration_id, name FROM effect_sql_migrations WHERE migration_id = 111
            `;
            assert.deepStrictEqual(legacyRows, [
              { migration_id: 111, name: "NativeForwardConsent" },
            ]);
            const atumTables = yield* sql`
              SELECT name FROM sqlite_master WHERE type = 'table' AND name = ${ATUM_MIGRATIONS_TABLE}
            `;
            assert.deepStrictEqual(atumTables, []);
          }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: badUpstreamPath })));

          // Case 3 (P2): occupied atum_sql_migrations ID with conflicting name rejects with BadState
          const conflictAtumPath = NodePath.join(tempDir, "conflict-atum-name.sqlite");
          yield* Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`PRAGMA journal_mode = DELETE`;
            yield* seedLegacyForkDatabase(111);
            yield* sql`
              CREATE TABLE atum_sql_migrations (
                migration_id integer PRIMARY KEY NOT NULL,
                created_at datetime NOT NULL DEFAULT current_timestamp,
                name VARCHAR(255) NOT NULL
              )
            `;
            yield* sql`
              INSERT INTO atum_sql_migrations (migration_id, created_at, name)
              VALUES (1, '2026-11-30 00:00:00', 'UnexpectedAtumMigration')
            `;
          }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: conflictAtumPath })));

          const conflictBytesBefore = NodeFS.readFileSync(conflictAtumPath);
          const conflictExit = yield* Effect.exit(
            Effect.void.pipe(
              Effect.provide(
                layerFromPath(conflictAtumPath).pipe(Layer.provide(NodeServices.layer)),
              ),
            ),
          );
          const conflictMsg = extractBadStateMessage(conflictExit);
          assert.include(conflictMsg, "1_UnexpectedAtumMigration");
          assert.include(conflictMsg, "1_NativeForwardConsent");
          assert.isTrue(
            conflictBytesBefore.equals(NodeFS.readFileSync(conflictAtumPath)),
            "DB with conflicting atum_sql_migrations name must remain byte-identical",
          );

          // Case 4: upstream 1..133 (no legacy fork rows) + conflicting atum_sql_migrations row 1
          // must fail with BadState before WAL setup and keep the file byte-identical.
          const upstreamOnlyConflictPath = NodePath.join(
            tempDir,
            "upstream-only-atum-conflict.sqlite",
          );
          yield* Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* runMigrations({ toMigrationInclusive: 133 });
            yield* sql`
              CREATE TABLE atum_sql_migrations (
                migration_id integer PRIMARY KEY NOT NULL,
                created_at datetime NOT NULL DEFAULT current_timestamp,
                name VARCHAR(255) NOT NULL
              )
            `;
            yield* sql`
              INSERT INTO atum_sql_migrations (migration_id, created_at, name)
              VALUES (1, '2026-12-08 00:00:00', 'ConflictingAtumRow')
            `;
          }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: upstreamOnlyConflictPath })));

          const upstreamConflictBytesBefore = NodeFS.readFileSync(upstreamOnlyConflictPath);
          const upstreamConflictExit = yield* Effect.exit(
            Effect.void.pipe(
              Effect.provide(
                layerFromPath(upstreamOnlyConflictPath).pipe(Layer.provide(NodeServices.layer)),
              ),
            ),
          );
          const upstreamConflictMsg = extractBadStateMessage(upstreamConflictExit);
          assert.include(upstreamConflictMsg, "1_ConflictingAtumRow");
          assert.include(upstreamConflictMsg, "1_NativeForwardConsent");
          assert.isFalse(NodeFS.existsSync(`${upstreamOnlyConflictPath}-wal`));
          assert.isFalse(NodeFS.existsSync(`${upstreamOnlyConflictPath}-shm`));
          assert.isTrue(
            upstreamConflictBytesBefore.equals(NodeFS.readFileSync(upstreamOnlyConflictPath)),
            "DB with upstream 1..133 and conflicting atum_sql_migrations row must stay byte-identical",
          );
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => NodeFS.rmSync(tempDir, { recursive: true, force: true })),
          ),
        );
      }),
  );

  it.effect(
    "service preflight allows pre-upgrade Atum fork history and blocks unknown 111-113 rows",
    () =>
      Effect.gen(function* () {
        const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "atum-preflight-"));
        yield* Effect.gen(function* () {
          const legacyPath = NodePath.join(tempDir, "legacy.sqlite");
          yield* seedLegacyForkDatabase(113).pipe(
            Effect.provide(NodeSqliteClient.layer({ filename: legacyPath })),
          );
          assert.strictEqual(
            runServicePreflight({
              databasePath: legacyPath,
              launcherProtocol: SERVICE_LAUNCHER_PROTOCOL,
            }).status,
            "ready",
          );

          const unknownPath = NodePath.join(tempDir, "unknown.sqlite");
          yield* Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* runMigrations({ toMigrationInclusive: 110 });
            yield* sql`
            INSERT INTO effect_sql_migrations (migration_id, name)
            VALUES (112, 'UnknownMigration')
          `;
          }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: unknownPath })));

          const blocked = runServicePreflight({
            databasePath: unknownPath,
            launcherProtocol: SERVICE_LAUNCHER_PROTOCOL,
          });
          assert.strictEqual(blocked.status, "blocked");
          if (blocked.status === "blocked") {
            assert.include(blocked.reason, "112_UnknownMigration");
          }
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => NodeFS.rmSync(tempDir, { recursive: true, force: true })),
          ),
        );
      }),
  );

  it.effect("registers every Atum migration file", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = path.join(import.meta.dirname, "AtumMigrations");
      const files = (yield* fs.readDirectory(dir)).flatMap((name) => {
        const match = /^(\d+)_(\w+)\.ts$/.exec(name);
        return match ? [[Number(match[1]), match[2]] as const] : [];
      });
      assert.deepStrictEqual(
        files.toSorted(([a], [b]) => a - b),
        atumMigrationManifest,
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "applies Atum migration 5 (WorkThreadViewState) and cleans up state rows when a thread is deleted",
    () =>
      Effect.gen(function* () {
        const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "atum-mig-005-"));
        const dbPath = NodePath.join(tempDir, "statev2.sqlite");
        try {
          yield* Effect.gen(function* () {
            yield* runMigrations();
            const sql = yield* SqlClient.SqlClient;
            const atumRows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
              SELECT migration_id, name FROM ${sql(ATUM_MIGRATIONS_TABLE)} ORDER BY migration_id
            `;
            assert.deepStrictEqual(
              atumRows.map((row) => [row.migration_id, row.name] as const),
              atumMigrationManifest,
            );
            assert.deepStrictEqual(
              atumRows.find((row) => row.migration_id === 5),
              {
                migration_id: 5,
                name: "WorkThreadViewState",
              },
            );

            const columns = yield* sql<{ readonly name: string }>`
              PRAGMA table_info(work_thread_view_state)
            `;
            assert.deepStrictEqual(
              columns.map((col) => col.name),
              ["thread_id", "revision", "state_json", "updated_at"],
            );

            const now = "2026-12-13T12:00:00.000Z";
            yield* sql`
              INSERT INTO orchestration_v2_projection_threads (
                thread_id, project_id, title, default_provider, runtime_mode,
                interaction_mode, active_provider_thread_id, created_at, updated_at,
                archived_at, deleted_at, payload_json
              ) VALUES (
                't-005', 'p-005', 'Deck', 'codex', 'full-access',
                'default', NULL, ${now}, ${now},
                NULL, NULL, '{}'
              )
            `;
            yield* sql`
              INSERT INTO work_thread_view_state (thread_id, revision, state_json, updated_at)
              VALUES ('t-005', 1, '{"version":1,"revision":1}', ${now})
            `;

            yield* sql`
              UPDATE orchestration_v2_projection_threads
              SET deleted_at = ${now}
              WHERE thread_id = 't-005'
            `;
            const remaining = yield* sql<{ readonly thread_id: string }>`
              SELECT thread_id FROM work_thread_view_state WHERE thread_id = 't-005'
            `;
            assert.deepStrictEqual(remaining, []);
          }).pipe(Effect.provide(layerFromPath(dbPath).pipe(Layer.provide(NodeServices.layer))));
        } finally {
          NodeFS.rmSync(tempDir, { recursive: true, force: true });
        }
      }),
  );

  it.effect(
    "applies Atum migration 6 (WorkFileWriteLog) with indexes and cleans up rows on thread deletion",
    () =>
      Effect.gen(function* () {
        const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "atum-mig-006-"));
        const dbPath = NodePath.join(tempDir, "statev2.sqlite");
        try {
          yield* Effect.gen(function* () {
            yield* runMigrations();
            const sql = yield* SqlClient.SqlClient;
            const atumRows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
              SELECT migration_id, name FROM ${sql(ATUM_MIGRATIONS_TABLE)} ORDER BY migration_id
            `;
            assert.deepStrictEqual(
              atumRows.map((row) => [row.migration_id, row.name] as const),
              atumMigrationManifest,
            );
            assert.deepStrictEqual(
              atumRows.find((row) => row.migration_id === 6),
              {
                migration_id: 6,
                name: "WorkFileWriteLog",
              },
            );
            assert.deepStrictEqual(atumRows.at(-1), {
              migration_id: 10,
              name: "DesktopPeerBindingIndexes",
            });

            const columns = yield* sql<{ readonly name: string; readonly pk: number }>`
              PRAGMA table_info(work_file_write_log)
            `;
            assert.deepStrictEqual(
              columns.map((col) => col.name),
              [
                "thread_id",
                "request_id",
                "kind",
                "path",
                "base_sha256",
                "result_sha256",
                "temp_file_name",
                "expected_version",
                "writer",
                "state",
                "live_request_ids",
                "window_id",
                "editor_instance_id",
                "at",
              ],
            );
            assert.deepStrictEqual(
              columns.filter((col) => col.pk > 0).map((col) => col.name),
              ["thread_id", "request_id"],
            );

            const indexes = yield* sql<{ readonly name: string }>`
              SELECT name FROM sqlite_master
              WHERE type = 'index' AND tbl_name = 'work_file_write_log' AND sql IS NOT NULL
              ORDER BY name
            `;
            assert.deepStrictEqual(
              indexes.map((row) => row.name),
              [
                "idx_work_file_write_log_kind_state",
                "idx_work_file_write_log_thread_at",
                "idx_work_file_write_log_thread_path_state",
              ],
            );

            const now = "2026-12-13T12:00:00.000Z";
            yield* sql`
              INSERT INTO orchestration_v2_projection_threads (
                thread_id, project_id, title, default_provider, runtime_mode,
                interaction_mode, active_provider_thread_id, created_at, updated_at,
                archived_at, deleted_at, payload_json
              ) VALUES (
                't-006-soft', 'p-006', 'Memo', 'codex', 'full-access',
                'default', NULL, ${now}, ${now},
                NULL, NULL, '{}'
              ), (
                't-006-hard', 'p-006', 'Deck', 'codex', 'full-access',
                'default', NULL, ${now}, ${now},
                NULL, NULL, '{}'
              )
            `;
            yield* sql`
              INSERT INTO work_file_write_log (
                thread_id, request_id, kind, path, base_sha256, result_sha256,
                temp_file_name, expected_version, writer, state, live_request_ids, at
              ) VALUES (
                't-006-soft', 'req-1', 'write', 'Memo.docx', NULL, 'abc',
                NULL, NULL, 'user', 'committed', NULL, ${now}
              ), (
                't-006-hard', 'req-2', 'live', 'Deck.pptx', 'def', NULL,
                NULL, 1, 'assistant', 'unknown_outcome', NULL, ${now}
              )
            `;

            // Soft delete cleans up work_file_write_log rows
            yield* sql`
              UPDATE orchestration_v2_projection_threads
              SET deleted_at = ${now}
              WHERE thread_id = 't-006-soft'
            `;
            // Hard delete cleans up work_file_write_log rows
            yield* sql`
              DELETE FROM orchestration_v2_projection_threads
              WHERE thread_id = 't-006-hard'
            `;
            const remaining = yield* sql<{ readonly thread_id: string }>`
              SELECT thread_id FROM work_file_write_log
            `;
            assert.deepStrictEqual(remaining, []);
          }).pipe(Effect.provide(layerFromPath(dbPath).pipe(Layer.provide(NodeServices.layer))));
        } finally {
          NodeFS.rmSync(tempDir, { recursive: true, force: true });
        }
      }),
  );

  it.effect(
    "servicePreflight validates atum_sql_migrations and blocks unknown, conflicting, or non-contiguous Atum ledgers",
    () =>
      Effect.gen(function* () {
        const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "atum-preflight-"));
        const dbPath = NodePath.join(tempDir, "state.sqlite");
        const v2DbPath = NodePath.join(tempDir, "statev2.sqlite");
        const preflight = (target = dbPath) =>
          runServicePreflight({
            databasePath: target,
            launcherProtocol: SERVICE_LAUNCHER_PROTOCOL,
          });
        try {
          yield* runMigrations().pipe(
            Effect.provide(layerFromPath(dbPath).pipe(Layer.provide(NodeServices.layer))),
          );

          // Valid upstream + Atum ledgers pass preflight.
          assert.strictEqual(preflight().status, "ready");

          // 1. Unknown newer Atum migration id blocks preflight (and statev2 fallback inherits the block).
          yield* Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`
              INSERT INTO ${sql(ATUM_MIGRATIONS_TABLE)} (migration_id, name)
              VALUES (99, 'FutureAtumMigration')
            `;
          }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
          const newerBlocked = preflight();
          assert.strictEqual(newerBlocked.status, "blocked");
          if (newerBlocked.status === "blocked") {
            assert.include(newerBlocked.reason, "99_FutureAtumMigration");
          }
          assert.deepStrictEqual(preflight(v2DbPath), newerBlocked);

          // 2. Conflicting Atum migration name blocks preflight.
          yield* Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`DELETE FROM ${sql(ATUM_MIGRATIONS_TABLE)} WHERE migration_id = 99`;
            yield* sql`
              UPDATE ${sql(ATUM_MIGRATIONS_TABLE)}
              SET name = 'CorruptedAtumName'
              WHERE migration_id = 8
            `;
          }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
          const nameConflict = preflight();
          assert.strictEqual(nameConflict.status, "blocked");
          if (nameConflict.status === "blocked") {
            assert.include(nameConflict.reason, "8_CorruptedAtumName");
          }

          // 3. Non-contiguous Atum migration ledger blocks preflight.
          yield* Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`
              UPDATE ${sql(ATUM_MIGRATIONS_TABLE)}
              SET name = 'DesktopPeerBindings'
              WHERE migration_id = 8
            `;
            yield* sql`DELETE FROM ${sql(ATUM_MIGRATIONS_TABLE)} WHERE migration_id = 7`;
          }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
          const gapBlocked = preflight();
          assert.strictEqual(gapBlocked.status, "blocked");
          if (gapBlocked.status === "blocked") {
            assert.include(gapBlocked.reason, "7_CompanyDoor");
          }
        } finally {
          NodeFS.rmSync(tempDir, { recursive: true, force: true });
        }
      }),
  );

  it.effect(
    "applies Atum migration 9 (WorkThreadHiddenIndex) and uses partial index for visible-thread queries",
    () =>
      Effect.gen(function* () {
        const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "atum-mig-009-"));
        const dbPath = NodePath.join(tempDir, "statev2.sqlite");
        try {
          yield* Effect.gen(function* () {
            yield* runMigrations();
            const sql = yield* SqlClient.SqlClient;
            const indexes = yield* sql<{ readonly name: string }>`
              SELECT name
              FROM sqlite_master
              WHERE type = 'index'
                AND name = 'orchestration_v2_projection_threads_visible_idx'
            `;
            assert.strictEqual(indexes.length, 1);

            const plan = yield* sql<{ readonly detail: string }>`
              EXPLAIN QUERY PLAN
              SELECT thread_id
              FROM orchestration_v2_projection_threads
              WHERE project_id = 'proj-1'
                AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.hidden') END IS NOT 1
              ORDER BY updated_at DESC
            `;
            assert.ok(
              plan.some((row) =>
                row.detail.includes("orchestration_v2_projection_threads_visible_idx"),
              ),
              `Expected EXPLAIN QUERY PLAN to use orchestration_v2_projection_threads_visible_idx, got: ${JSON.stringify(plan)}`,
            );

            // The index predicate runs on every write. A payload that is not JSON must still
            // store, as it does upstream, instead of failing the write (or this migration).
            const now = "2026-12-28T00:00:00.000Z";
            yield* sql`
              INSERT INTO orchestration_v2_projection_threads (
                thread_id, project_id, title, default_provider, runtime_mode,
                interaction_mode, active_provider_thread_id, created_at, updated_at,
                archived_at, deleted_at, payload_json
              ) VALUES (
                'thread-not-json', 'proj-1', 'Legacy', 'codex', 'full-access',
                'default', NULL, ${now}, ${now},
                NULL, NULL, '{not json'
              )
            `;
            const stored = yield* sql<{ readonly thread_id: string }>`
              SELECT thread_id
              FROM orchestration_v2_projection_threads
              WHERE project_id = 'proj-1'
                AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.hidden') END IS NOT 1
            `;
            assert.deepStrictEqual(
              stored.map((row) => row.thread_id),
              ["thread-not-json"],
            );
          }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
        } finally {
          NodeFS.rmSync(tempDir, { recursive: true, force: true });
        }
      }),
  );
});
