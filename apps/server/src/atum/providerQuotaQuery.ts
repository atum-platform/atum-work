import type { ModelSelection } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import {
  ProjectionStoreSetupError,
  type ProjectionStoreV2Error,
} from "../orchestration-v2/ProjectionStore.ts";
import type { ProviderQuotaFailure } from "../orchestration-v2/ProviderFallback.ts";

/**
 * Queries the latest unrecovered `usage_limit` root provider failure for a provider instance
 * and model selection (extracted from `ProjectionStore.ts`).
 */
export const getProviderQuotaFailure = (
  sql: SqlClient.SqlClient,
  selection: ModelSelection,
  shareGoQuota: boolean,
): Effect.Effect<ProviderQuotaFailure | undefined, ProjectionStoreV2Error> => {
  const modelMatches = (alias: "run" | "recovered") => {
    const path = sql.literal(`${alias}.payload_json`);
    return shareGoQuota
      ? sql`json_extract(${path}, '$.modelSelection.model') GLOB 'opencode-go/*'`
      : sql`json_extract(${path}, '$.modelSelection.model') = ${selection.model}`;
  };
  return sql<{ readonly reset_at: string | null; readonly observed_at: string }>`
    SELECT json_extract(failure.payload_json, '$.failure.resetAt') AS reset_at,
      failure.updated_at AS observed_at
    FROM orchestration_v2_projection_turn_items failure
    CROSS JOIN orchestration_v2_projection_runs run ON run.run_id = failure.run_id
    WHERE failure.type = 'error' AND failure.status = 'failed'
      AND CASE WHEN json_valid(failure.payload_json) THEN
        json_extract(failure.payload_json, '$.failure.class') = 'usage_limit'
        ELSE 0 END
      AND run.provider_instance_id = ${selection.instanceId}
      AND run.status = 'failed'
      AND failure.node_id IS json_extract(run.payload_json, '$.rootNodeId')
      AND ${modelMatches("run")}
      AND failure.turn_item_id = (
        SELECT terminal.turn_item_id FROM orchestration_v2_projection_turn_items terminal
        WHERE terminal.thread_id = run.thread_id AND terminal.run_id = run.run_id
          AND terminal.node_id IS failure.node_id
          AND terminal.type = 'error' AND terminal.status = 'failed'
        ORDER BY terminal.updated_at DESC, terminal.ordinal DESC, terminal.turn_item_id DESC
        LIMIT 1
      )
      AND NOT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_runs recovered
        WHERE recovered.provider_instance_id = run.provider_instance_id
          AND recovered.status = 'completed'
          AND json_extract(recovered.payload_json, '$.startedAt') > failure.updated_at
          AND ${modelMatches("recovered")}
      )
    ORDER BY failure.updated_at DESC, failure.turn_item_id DESC
    LIMIT 1
  `.pipe(
    Effect.map((rows) => {
      const row = rows[0];
      return row === undefined ? undefined : { resetAt: row.reset_at, observedAt: row.observed_at };
    }),
    Effect.mapError((cause) => new ProjectionStoreSetupError({ cause })),
  );
};
