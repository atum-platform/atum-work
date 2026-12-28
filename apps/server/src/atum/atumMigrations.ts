import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

import {
  ATUM_FORK_COLLISION_START_ID,
  assertAtumLedgerCompatible,
  hasPendingAtumMigrations,
  projectValidatedAtumForkHistory,
} from "../persistence/AtumMigrations/AtumMigrations.ts";
import {
  BUILD_MIGRATION_HEAD,
  checkMigrationHistory,
} from "../persistence/Migrations.ts";
import { reconciledV2PreviewHistory } from "../persistence/reconcileV2PreviewMigration.ts";
import * as DesktopPeerAuthority from "./desktopPeer/authority.ts";

const FIRST_V2_MIGRATION_ID = 55;

/** Set to `true` during read-only inspection (`checkDatabaseFile`, `runMigrations` pre-check). */
export const AtumSqliteReadOnlyCheck = Context.Reference<boolean>(
  "t3/atum/AtumSqliteReadOnlyCheck",
  { defaultValue: () => false },
);

/** Set to `true` inside Atum server SQLite persistence (`atumSqlitePersistence.ts`). */
export const AtumSqliteServerMode = Context.Reference<boolean>(
  "t3/atum/AtumSqliteServerMode",
  { defaultValue: () => false },
);

/**
 * Pure read-only validation of recorded migration history (including projected V2-preview and
 * Atum fork reconciliations). Runs before persistent SQLite WAL setup and before any ledger
 * write so incompatible databases fail with BadState while remaining byte-identical on disk.
 */
export const assertMigrationHistoryCompatible = Effect.fn("assertMigrationHistoryCompatible")(
  function* (throughId?: number) {
    const sql = yield* SqlClient.SqlClient;
    const tables = yield* sql`
      SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
    `;
    if (tables.length === 0) {
      if (throughId === undefined || throughId >= ATUM_FORK_COLLISION_START_ID) {
        yield* assertAtumLedgerCompatible();
      }
      return;
    }
    const recorded = yield* sql<{
      readonly migration_id: number;
      readonly name: string;
    }>`SELECT migration_id, name FROM effect_sql_migrations`;
    const includesV2 = throughId === undefined || throughId >= FIRST_V2_MIGRATION_ID;
    let projected: ReadonlyArray<{ readonly id: number; readonly name: string }> = recorded.map(
      (row) => ({ id: row.migration_id, name: row.name }),
    );
    if (includesV2) {
      const afterPreview = reconciledV2PreviewHistory(projected);
      if (afterPreview === null) {
        return yield* new Migrator.MigrationError({
          kind: "BadState",
          message: "Cannot upgrade V2 preview with unexpected later migrations.",
        });
      }
      projected = afterPreview;
    }
    if (throughId === undefined || throughId >= ATUM_FORK_COLLISION_START_ID) {
      projected = yield* projectValidatedAtumForkHistory(projected);
    }
    if (includesV2) {
      const checked = checkMigrationHistory(projected, throughId);
      if (checked.reason !== undefined) {
        return yield* new Migrator.MigrationError({
          kind: "BadState",
          message: checked.reason,
        });
      }
    }
  },
);

/**
 * Mirrors the Migrator, which runs only ids above the highest recorded, plus the V2-preview
 * reconciliation and any pending Atum migrations.
 */
export const hasPendingMigrations = Effect.fn("hasPendingMigrations")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
  `;
  if (tables.length === 0) return true;
  const rows = yield* sql<{ readonly latestId: number | null; readonly previewRows: number }>`
    SELECT
      MAX(migration_id) AS latestId,
      SUM(name = 'OrchestrationV2' AND migration_id IN (53, 54)) AS previewRows
    FROM effect_sql_migrations
  `;
  const row = rows[0];
  return (
    (row?.latestId ?? 0) < BUILD_MIGRATION_HEAD ||
    (row?.previewRows ?? 0) > 0 ||
    (yield* hasPendingAtumMigrations())
  );
});

/**
 * In CLI mode (`Sqlite.layerCliConfig`), retires legacy unbound desktop-peer rows before
 * `auth connect-device list` inspects `auth_sessions`, without applying pending Atum migrations
 * ahead of Desktop's upgrade snapshot.
 */
export const retireLegacyDesktopPeerRowsForCliIfPending = Effect.fn(
  "atumMigrations.retireLegacyDesktopPeerRowsForCliIfPending",
)(function* () {
  const readOnly = yield* AtumSqliteReadOnlyCheck;
  const serverMode = yield* AtumSqliteServerMode;
  if (readOnly || serverMode) return;
  if (!(yield* hasPendingAtumMigrations())) return;
  yield* DesktopPeerAuthority.DesktopPeerAuthority.pipe(
    Effect.flatMap((authority) => authority.revokeUnbound({ all: false })),
    Effect.provide(DesktopPeerAuthority.layer),
  );
});
