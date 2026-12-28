import type { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import { ProjectionStoreReadError } from "../orchestration-v2/ProjectionStore.ts";

export interface WorkPresentationSnapshot {
  readonly epoch: number;
  readonly agentInstructions: string;
}

/**
 * Snapshots or loads the immutable per-thread Work presentation epoch and frozen agent instructions
 * in `work_thread_presentation` (inheriting from `parentThreadId` on fork).
 */
export const snapshotWorkPresentation = (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  instructions: string,
  legacyInstructions: string,
  epoch: number,
  parentThreadId: ThreadId | null,
): Effect.Effect<WorkPresentationSnapshot, ProjectionStoreReadError> =>
  sql<{ readonly epoch: number; readonly agent_instructions: string }>`
    INSERT INTO work_thread_presentation (thread_id, epoch, agent_instructions)
    SELECT ${threadId}, COALESCE(parent.epoch, ${epoch}),
      COALESCE(parent.agent_instructions,
        CASE WHEN COALESCE(parent.epoch, ${epoch}) = 0 THEN ${legacyInstructions} ELSE ${instructions} END)
    FROM (SELECT 1) LEFT JOIN work_thread_presentation AS parent ON parent.thread_id = ${parentThreadId}
    WHERE 1
    ON CONFLICT(thread_id) DO UPDATE SET agent_instructions =
      COALESCE(work_thread_presentation.agent_instructions,
        CASE WHEN epoch = 0 THEN ${legacyInstructions} ELSE excluded.agent_instructions END)
    RETURNING epoch, agent_instructions
  `.pipe(
    Effect.map(([row]) => ({
      epoch: row!.epoch,
      agentInstructions: row!.agent_instructions,
    })),
    Effect.mapError((cause) => new ProjectionStoreReadError({ threadId, cause })),
  );
