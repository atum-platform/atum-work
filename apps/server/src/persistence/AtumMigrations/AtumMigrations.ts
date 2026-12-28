// oxlint-disable effecttsgo/node-builtin-import -- recordedAtumMigrations reads atum_sql_migrations synchronously for service preflight.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

import AtumMigration0001 from "./001_NativeForwardConsent.ts";
import AtumMigration0002 from "./002_WorkPresentation.ts";
import AtumMigration0003 from "./003_McpLaunchReceipts.ts";
import AtumMigration0004 from "./004_PhoneDoor.ts";
import AtumMigration0005 from "./005_WorkThreadViewState.ts";
import AtumMigration0006 from "./006_WorkFileWriteLog.ts";
import AtumMigration0007 from "./007_CompanyDoor.ts";
import AtumMigration0008 from "./008_DesktopPeerBindings.ts";
import AtumMigration0009 from "./009_WorkThreadHiddenIndex.ts";
import AtumMigration0010 from "./010_DesktopPeerBindingIndexes.ts";
import AtumMigration0011 from "./011_WorkWriteTempsAndIndexes.ts";

export const ATUM_MIGRATIONS_TABLE = "atum_sql_migrations";

export const ATUM_FORK_COLLISION_START_ID = 111;
const ATUM_FORK_COLLISION_END_ID = 113;

const ATUM_FORK_COLLISION_ENTRIES = [
  {
    legacyId: 111,
    atumId: 1,
    name: "NativeForwardConsent",
    upstreamName: "SupersededRunAttemptIndex",
  },
  {
    legacyId: 112,
    atumId: 2,
    name: "WorkPresentation",
    upstreamName: "LayoutCommandApprovals",
  },
  {
    legacyId: 113,
    atumId: 3,
    name: "McpLaunchReceipts",
    upstreamName: "WorkflowSkippedRuns",
  },
] as const;

type ForkCollisionEntry = (typeof ATUM_FORK_COLLISION_ENTRIES)[number];

const collisionEntryByLegacyId = new Map<number, ForkCollisionEntry>(
  ATUM_FORK_COLLISION_ENTRIES.map((entry) => [entry.legacyId, entry]),
);

const atumMigrationEntries = [
  [1, "NativeForwardConsent", AtumMigration0001],
  [2, "WorkPresentation", AtumMigration0002],
  [3, "McpLaunchReceipts", AtumMigration0003],
  [4, "PhoneDoor", AtumMigration0004],
  [5, "WorkThreadViewState", AtumMigration0005],
  [6, "WorkFileWriteLog", AtumMigration0006],
  [7, "CompanyDoor", AtumMigration0007],
  [8, "DesktopPeerBindings", AtumMigration0008],
  [9, "WorkThreadHiddenIndex", AtumMigration0009],
  [10, "DesktopPeerBindingIndexes", AtumMigration0010],
  [11, "WorkWriteTempsAndIndexes", AtumMigration0011],
] as const;

export const atumMigrationManifest = atumMigrationEntries.map(([id, name]) => [id, name] as const);

const latestAtumMigrationId = Math.max(...atumMigrationEntries.map(([id]) => id));

const makeAtumMigrationLoader = (throughId?: number) =>
  Migrator.fromRecord(
    Object.fromEntries(
      atumMigrationEntries
        .filter(([id]) => throughId === undefined || id <= throughId)
        .map(([id, name, migration]) => [`${id}_${name}`, migration]),
    ),
  );

type MigrationRow = { readonly id: number; readonly name: string };

type LedgerRowWithTimestamp = {
  readonly migration_id: number;
  readonly name: string;
  readonly created_at: string;
};

type ForkHistoryAnalysis<Row extends MigrationRow> =
  | {
      readonly status: "noop";
      readonly forkRows: readonly [];
    }
  | {
      readonly status: "reconcile";
      readonly forkRows: ReadonlyArray<{ readonly entry: ForkCollisionEntry; readonly row: Row }>;
    }
  | {
      readonly status: "invalid";
      readonly reason: string;
    };

function formatRow(row: MigrationRow): string {
  return `${row.id}_${row.name}`;
}

const atumMigrationNameById = new Map<number, string>(
  atumMigrationEntries.map(([id, name]) => [id, name]),
);

function validateAtumLedgerRows(
  existingAtumRows: ReadonlyMap<number, string>,
  pendingLegacyAtumIds?: ReadonlySet<number>,
):
  | { readonly ok: true; readonly coveredAtumIds: Set<number> }
  | { readonly ok: false; readonly reason: string } {
  const conflictingAtumRows: Array<string> = [];
  const coveredAtumIds = new Set<number>();

  for (const [id, recordedName] of existingAtumRows) {
    const expectedName = atumMigrationNameById.get(id);
    if (expectedName === undefined) {
      conflictingAtumRows.push(`${id}_${recordedName} (unknown Atum migration id)`);
    } else if (recordedName !== expectedName) {
      conflictingAtumRows.push(`${id}_${recordedName} (expected: ${id}_${expectedName})`);
    } else {
      coveredAtumIds.add(id);
    }
  }
  if (conflictingAtumRows.length > 0) {
    return {
      ok: false,
      reason: `Conflicting rows in ${ATUM_MIGRATIONS_TABLE}: ${conflictingAtumRows.join(", ")}.`,
    };
  }
  if (coveredAtumIds.size > 0) {
    const highestRecordedAtumId = Math.max(...coveredAtumIds);
    const missingPrior = atumMigrationEntries.filter(
      ([id]) =>
        id < highestRecordedAtumId &&
        !coveredAtumIds.has(id) &&
        !(pendingLegacyAtumIds?.has(id) ?? false),
    );
    if (missingPrior.length > 0) {
      return {
        ok: false,
        reason: `Non-contiguous rows in ${ATUM_MIGRATIONS_TABLE}; missing prior Atum migration(s): ${missingPrior.map(([id, name]) => `${id}_${name}`).join(", ")}.`,
      };
    }
  }
  return { ok: true, coveredAtumIds };
}

function analyzeAtumForkHistory<Row extends MigrationRow>(
  rowsAtOrAbove111: ReadonlyArray<Row>,
  existingAtumRows?: ReadonlyMap<number, string>,
): ForkHistoryAnalysis<Row> {
  const forkRows: Array<{ readonly entry: ForkCollisionEntry; readonly row: Row }> = [];
  const upstreamCollisionRows: Array<Row> = [];
  const unknownCollisionRows: Array<Row> = [];
  const rowsAbove113: Array<Row> = [];

  for (const row of rowsAtOrAbove111) {
    if (row.id > ATUM_FORK_COLLISION_END_ID) {
      rowsAbove113.push(row);
      continue;
    }
    const entry = collisionEntryByLegacyId.get(row.id);
    if (entry === undefined) continue;
    if (row.name === entry.name) {
      forkRows.push({ entry, row });
    } else if (row.name === entry.upstreamName) {
      upstreamCollisionRows.push(row);
    } else {
      unknownCollisionRows.push(row);
    }
  }

  if (unknownCollisionRows.length > 0) {
    return {
      status: "invalid",
      reason: `Unexpected migration rows in Atum fork collision range (${ATUM_FORK_COLLISION_START_ID}-${ATUM_FORK_COLLISION_END_ID}): ${unknownCollisionRows.map(formatRow).join(", ")}.`,
    };
  }

  const pendingLegacyAtumIds = new Set(forkRows.map(({ entry }) => entry.atumId));
  const atumLedgerValidation =
    existingAtumRows === undefined
      ? ({ ok: true, coveredAtumIds: new Set<number>() } as const)
      : validateAtumLedgerRows(existingAtumRows, pendingLegacyAtumIds);
  if (!atumLedgerValidation.ok) {
    return {
      status: "invalid",
      reason: atumLedgerValidation.reason,
    };
  }

  if (forkRows.length === 0) {
    return { status: "noop", forkRows: [] };
  }

  if (rowsAbove113.length > 0) {
    return {
      status: "invalid",
      reason: `Cannot reconcile Atum fork migration rows (${forkRows.map(({ row }) => formatRow(row)).join(", ")}) alongside later migrations (${rowsAbove113.map(formatRow).join(", ")}).`,
    };
  }

  if (upstreamCollisionRows.length > 0) {
    return {
      status: "invalid",
      reason: `Cannot reconcile mixed Atum fork (${forkRows.map(({ row }) => formatRow(row)).join(", ")}) and upstream (${upstreamCollisionRows.map(formatRow).join(", ")}) migration rows.`,
    };
  }

  const coveredAtumIds = new Set(atumLedgerValidation.coveredAtumIds);
  for (const { entry } of forkRows) {
    coveredAtumIds.add(entry.atumId);
  }
  const highestAtumId = Math.max(...forkRows.map(({ entry }) => entry.atumId));
  const missingPrior = ATUM_FORK_COLLISION_ENTRIES.filter(
    (entry) => entry.atumId < highestAtumId && !coveredAtumIds.has(entry.atumId),
  );
  if (missingPrior.length > 0) {
    return {
      status: "invalid",
      reason: `Cannot reconcile non-contiguous Atum fork migration rows (${forkRows.map(({ row }) => formatRow(row)).join(", ")}); missing prior Atum migration(s): ${missingPrior.map((entry) => `${entry.legacyId}_${entry.name}`).join(", ")}.`,
    };
  }

  return { status: "reconcile", forkRows };
}

/** Read the Atum migration ledger synchronously for service preflight. Returns null if unreadable. */
export function recordedAtumMigrations(databasePath: string): ReadonlyMap<number, string> | null {
  let db: NodeSqlite.DatabaseSync;
  try {
    db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
  } catch {
    if (NodeFS.existsSync(databasePath)) return null;
    // Match recordedMigrations: the first V2 start imports state.sqlite before running migrations.
    return NodePath.basename(databasePath) === "statev2.sqlite"
      ? recordedAtumMigrations(NodePath.join(NodePath.dirname(databasePath), "state.sqlite"))
      : new Map();
  }
  try {
    const hasTable = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(ATUM_MIGRATIONS_TABLE);
    if (hasTable === undefined) return new Map();
    const rows = db
      .prepare(`SELECT migration_id, name FROM ${ATUM_MIGRATIONS_TABLE} ORDER BY migration_id`)
      .all();
    return new Map(rows.map((row) => [Number(row.migration_id), String(row.name)]));
  } catch {
    return null;
  } finally {
    try {
      db.close();
    } catch {
      // A read-only handle has nothing to flush; the result above already stands.
    }
  }
}

/** The upstream ledger history as startup's Atum fork reconciliation leaves it, or an error reason. */
export function reconciledAtumForkHistory(
  history: ReadonlyArray<MigrationRow>,
  existingAtumRows?: ReadonlyMap<number, string>,
):
  | { readonly ok: true; readonly history: ReadonlyArray<MigrationRow> }
  | { readonly ok: false; readonly reason: string } {
  const later = history.filter((row) => row.id >= ATUM_FORK_COLLISION_START_ID);
  const analysis = analyzeAtumForkHistory(later, existingAtumRows);
  if (analysis.status === "invalid") {
    return { ok: false, reason: analysis.reason };
  }
  if (analysis.status === "noop") {
    return { ok: true, history };
  }
  const removedIds = new Set(analysis.forkRows.map(({ row }) => row.id));
  return {
    ok: true,
    history: history.filter((row) => !removedIds.has(row.id)),
  };
}

const readAtumLedgerRows = Effect.fn("AtumMigrations.readAtumLedgerRows")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = ${ATUM_MIGRATIONS_TABLE}
  `;
  if (tables.length === 0) return new Map<number, string>();
  const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM ${sql(ATUM_MIGRATIONS_TABLE)}
  `;
  return new Map(rows.map((row) => [row.migration_id, row.name]));
});

export const assertAtumLedgerCompatible = Effect.fn("AtumMigrations.assertAtumLedgerCompatible")(
  function* (pendingLegacyAtumIds?: ReadonlySet<number>) {
    const existingAtumRows = yield* readAtumLedgerRows();
    const validation = validateAtumLedgerRows(existingAtumRows, pendingLegacyAtumIds);
    if (!validation.ok) {
      return yield* new Migrator.MigrationError({
        kind: "BadState",
        message: validation.reason,
      });
    }
  },
);

const readForkRangeAnalysis = Effect.fn("AtumMigrations.readForkRangeAnalysis")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const existingAtumRows = yield* readAtumLedgerRows();
  const tables = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
  `;
  if (tables.length === 0) {
    return analyzeAtumForkHistory([], existingAtumRows);
  }
  const rows = yield* sql<LedgerRowWithTimestamp>`
    SELECT migration_id, name, created_at
    FROM effect_sql_migrations
    WHERE migration_id >= ${ATUM_FORK_COLLISION_START_ID}
    ORDER BY migration_id
  `;
  return analyzeAtumForkHistory(
    rows.map((row) => ({
      id: row.migration_id,
      name: row.name,
      created_at: row.created_at,
    })),
    existingAtumRows,
  );
});

/**
 * Read-only validation of the Atum fork collision range and Atum migration ledger against SQLite.
 * Returns the projected upstream history after removing valid legacy Atum rows, or fails
 * with BadState without writing to disk.
 */
export const projectValidatedAtumForkHistory = Effect.fn(
  "AtumMigrations.projectValidatedAtumForkHistory",
)(function* (history: ReadonlyArray<MigrationRow>) {
  const later = history.filter((row) => row.id >= ATUM_FORK_COLLISION_START_ID);
  const existingAtumRows = yield* readAtumLedgerRows();
  const analysis = analyzeAtumForkHistory(later, existingAtumRows);
  if (analysis.status === "invalid") {
    return yield* new Migrator.MigrationError({
      kind: "BadState",
      message: analysis.reason,
    });
  }
  if (analysis.status === "noop") {
    return history;
  }
  const removedIds = new Set(analysis.forkRows.map(({ row }) => row.id));
  return history.filter((row) => !removedIds.has(row.id));
});

export const hasPendingAtumMigrations = Effect.fn("hasPendingAtumMigrations")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const upstreamTables = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
  `;
  if (upstreamTables.length > 0) {
    const forkRows = yield* sql<{ readonly count: number }>`
      SELECT COUNT(*) AS count
      FROM effect_sql_migrations
      WHERE (migration_id = 111 AND name = 'NativeForwardConsent')
         OR (migration_id = 112 AND name = 'WorkPresentation')
         OR (migration_id = 113 AND name = 'McpLaunchReceipts')
    `;
    if ((forkRows[0]?.count ?? 0) > 0) return true;
  }
  const atumTables = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = ${ATUM_MIGRATIONS_TABLE}
  `;
  if (atumTables.length === 0) return true;
  const existingAtumRows = yield* readAtumLedgerRows();
  if (!validateAtumLedgerRows(existingAtumRows).ok) return true;
  const latestRecordedId = existingAtumRows.size === 0 ? 0 : Math.max(...existingAtumRows.keys());
  return latestRecordedId < latestAtumMigrationId;
});

/**
 * Moves pre-split Atum fork ledger rows (111-113) from effect_sql_migrations into
 * atum_sql_migrations (1-3) in a single transaction, leaving upstream ids 111-113 free.
 * Read-only validation runs first so invalid histories and no-ops perform zero writes.
 */
export const reconcileAtumForkHistory = Effect.fn("reconcileAtumForkHistory")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const precheck = yield* readForkRangeAnalysis();
  if (precheck.status === "invalid") {
    return yield* new Migrator.MigrationError({
      kind: "BadState",
      message: precheck.reason,
    });
  }
  if (precheck.status === "noop") {
    return [] as ReadonlyArray<readonly [id: number, name: string]>;
  }

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const analysis = yield* readForkRangeAnalysis();
      if (analysis.status === "invalid") {
        return yield* new Migrator.MigrationError({
          kind: "BadState",
          message: analysis.reason,
        });
      }
      if (analysis.status === "noop") {
        return [] as ReadonlyArray<readonly [id: number, name: string]>;
      }

      // Match effect/sql/Migrator's SQLite ledger schema verbatim.
      yield* sql`
        CREATE TABLE IF NOT EXISTS ${sql(ATUM_MIGRATIONS_TABLE)} (
          migration_id integer PRIMARY KEY NOT NULL,
          created_at datetime NOT NULL DEFAULT current_timestamp,
          name VARCHAR(255) NOT NULL
        )
      `;

      const moved: Array<readonly [id: number, name: string]> = [];
      for (const { entry, row } of analysis.forkRows) {
        yield* sql`
          INSERT OR IGNORE INTO ${sql(ATUM_MIGRATIONS_TABLE)} (migration_id, created_at, name)
          VALUES (${entry.atumId}, ${row.created_at}, ${entry.name})
        `;
        yield* sql`
          DELETE FROM effect_sql_migrations
          WHERE migration_id = ${entry.legacyId} AND name = ${entry.name}
        `;
        moved.push([entry.atumId, entry.name]);
      }
      return moved;
    }),
  );
});

const run = Migrator.make({});

export const runAtumMigrations = Effect.fn("runAtumMigrations")(function* () {
  yield* assertAtumLedgerCompatible();
  const sql = yield* SqlClient.SqlClient;
  const ledger = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = ${ATUM_MIGRATIONS_TABLE}
  `;
  const [latest] =
    ledger.length === 0
      ? []
      : yield* sql<{ readonly id: number | null }>`
          SELECT MAX(migration_id) AS id FROM ${sql(ATUM_MIGRATIONS_TABLE)}
        `;
  const latestRecordedId = latest?.id ?? 0;
  const pending = atumMigrationEntries.filter(([id]) => id > latestRecordedId);
  const executedMigrations: Array<readonly [id: number, name: string]> = [];
  for (const [id] of pending) {
    executedMigrations.push(
      ...(yield* run({
        loader: makeAtumMigrationLoader(id),
        table: ATUM_MIGRATIONS_TABLE,
      })),
    );
  }
  return executedMigrations;
});
