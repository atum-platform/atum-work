import { CommandId, MessageId, ProjectId, RunId, ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";

import { type PersistenceSqlError, toPersistenceSqlError } from "./Errors.ts";

const MCP_LAUNCH_RECEIPT_TTL_MS = 24 * 60 * 60 * 1_000;
const EXPIRED_PRUNE_INTERVAL_MS = 15 * 60 * 1_000;
const EXPIRED_PRUNE_BATCH_SIZE = 256;

export interface McpLaunchReceipt {
  readonly principalScope: string;
  readonly clientRequestId: string;
  readonly requestFingerprint: string;
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  readonly projectId: ProjectId;
  readonly runId: RunId | null;
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
}

export interface GetMcpLaunchReceiptInput {
  readonly principalScope: string;
  readonly clientRequestId: string;
  readonly nowMs: number;
}

export interface ClaimMcpLaunchReceiptInput {
  readonly principalScope: string;
  readonly clientRequestId: string;
  readonly requestFingerprint: string;
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  readonly projectId: ProjectId;
  readonly nowMs: number;
  readonly ttlMs?: number;
}

export interface ClaimMcpLaunchReceiptResult {
  readonly receipt: McpLaunchReceipt;
  readonly claimed: boolean;
}

export interface RecordMcpLaunchRunInput {
  readonly principalScope: string;
  readonly clientRequestId: string;
  readonly commandId: CommandId;
  readonly runId: RunId | null;
}

export interface ReleaseMcpLaunchReceiptInput {
  readonly principalScope: string;
  readonly clientRequestId: string;
  readonly commandId: CommandId;
}

interface McpLaunchReceiptRow {
  readonly principal_scope: string;
  readonly client_request_id: string;
  readonly request_fingerprint: string;
  readonly command_id: string;
  readonly thread_id: string;
  readonly message_id: string;
  readonly project_id: string;
  readonly run_id: string | null;
  readonly created_at: number;
  readonly expires_at: number;
}

const rowToReceipt = (row: McpLaunchReceiptRow): McpLaunchReceipt => ({
  principalScope: row.principal_scope,
  clientRequestId: row.client_request_id,
  requestFingerprint: row.request_fingerprint,
  commandId: CommandId.make(row.command_id),
  threadId: ThreadId.make(row.thread_id),
  messageId: MessageId.make(row.message_id),
  projectId: ProjectId.make(row.project_id),
  runId: row.run_id === null ? null : RunId.make(row.run_id),
  createdAtMs: row.created_at,
  expiresAtMs: row.expires_at,
});

export class McpLaunchReceipts extends Context.Service<
  McpLaunchReceipts,
  {
    readonly get: (
      input: GetMcpLaunchReceiptInput,
    ) => Effect.Effect<Option.Option<McpLaunchReceipt>, PersistenceSqlError>;
    readonly claim: (
      input: ClaimMcpLaunchReceiptInput,
    ) => Effect.Effect<ClaimMcpLaunchReceiptResult, PersistenceSqlError>;
    readonly recordRun: (
      input: RecordMcpLaunchRunInput,
    ) => Effect.Effect<void, PersistenceSqlError>;
    readonly release: (
      input: ReleaseMcpLaunchReceiptInput,
    ) => Effect.Effect<void, PersistenceSqlError>;
    readonly pruneExpired: (
      nowMs: number,
      limit?: number,
    ) => Effect.Effect<void, PersistenceSqlError>;
  }
>()("t3/persistence/McpLaunchReceipts") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const lastPruneAtMs = yield* Ref.make<number>(0);

  const get: McpLaunchReceipts["Service"]["get"] = Effect.fn("McpLaunchReceipts.get")(
    function* (input) {
      const rows = yield* sql<McpLaunchReceiptRow>`
      SELECT
        principal_scope,
        client_request_id,
        request_fingerprint,
        command_id,
        thread_id,
        message_id,
        project_id,
        run_id,
        created_at,
        expires_at
      FROM mcp_launch_receipts
      WHERE principal_scope = ${input.principalScope}
        AND client_request_id = ${input.clientRequestId}
        AND expires_at > ${input.nowMs}
      LIMIT 1
    `.pipe(Effect.mapError(toPersistenceSqlError("McpLaunchReceipts.get")));
      const row = rows[0];
      return row === undefined ? Option.none() : Option.some(rowToReceipt(row));
    },
  );

  const pruneExpired: McpLaunchReceipts["Service"]["pruneExpired"] = Effect.fn(
    "McpLaunchReceipts.pruneExpired",
  )(function* (nowMs, limit = EXPIRED_PRUNE_BATCH_SIZE) {
    yield* sql`
      DELETE FROM mcp_launch_receipts
      WHERE rowid IN (
        SELECT rowid
        FROM mcp_launch_receipts
        WHERE expires_at <= ${nowMs}
        LIMIT ${Math.max(1, limit)}
      )
    `.pipe(Effect.mapError(toPersistenceSqlError("McpLaunchReceipts.pruneExpired")));
  });

  const maybePruneExpired = (nowMs: number): Effect.Effect<void, PersistenceSqlError> =>
    Ref.modify(lastPruneAtMs, (previous) =>
      nowMs - previous >= EXPIRED_PRUNE_INTERVAL_MS
        ? ([true, nowMs] as const)
        : ([false, previous] as const),
    ).pipe(
      Effect.flatMap((shouldPrune) =>
        shouldPrune ? pruneExpired(nowMs, EXPIRED_PRUNE_BATCH_SIZE) : Effect.void,
      ),
    );

  const claim: McpLaunchReceipts["Service"]["claim"] = Effect.fn("McpLaunchReceipts.claim")(
    function* (input) {
      const ttlMs = input.ttlMs ?? MCP_LAUNCH_RECEIPT_TTL_MS;
      const expiresAtMs = input.nowMs + ttlMs;
      // Only evict this single primary-key row if expired so concurrent launches do not contend on a table-wide DELETE.
      yield* sql`
        DELETE FROM mcp_launch_receipts
        WHERE principal_scope = ${input.principalScope}
          AND client_request_id = ${input.clientRequestId}
          AND expires_at <= ${input.nowMs}
      `.pipe(Effect.mapError(toPersistenceSqlError("McpLaunchReceipts.claim:evictExpired")));
      yield* sql`
        INSERT INTO mcp_launch_receipts (
          principal_scope,
          client_request_id,
          request_fingerprint,
          command_id,
          thread_id,
          message_id,
          project_id,
          run_id,
          created_at,
          expires_at
        )
        VALUES (
          ${input.principalScope},
          ${input.clientRequestId},
          ${input.requestFingerprint},
          ${input.commandId},
          ${input.threadId},
          ${input.messageId},
          ${input.projectId},
          NULL,
          ${input.nowMs},
          ${expiresAtMs}
        )
        ON CONFLICT (principal_scope, client_request_id) DO NOTHING
      `.pipe(Effect.mapError(toPersistenceSqlError("McpLaunchReceipts.claim:insert")));
      const stored = yield* get({
        principalScope: input.principalScope,
        clientRequestId: input.clientRequestId,
        nowMs: input.nowMs,
      });
      yield* maybePruneExpired(input.nowMs).pipe(Effect.ignore);
      const receipt = Option.getOrElse(stored, () => ({
        principalScope: input.principalScope,
        clientRequestId: input.clientRequestId,
        requestFingerprint: input.requestFingerprint,
        commandId: input.commandId,
        threadId: input.threadId,
        messageId: input.messageId,
        projectId: input.projectId,
        runId: null,
        createdAtMs: input.nowMs,
        expiresAtMs,
      }));
      return {
        receipt,
        claimed: receipt.commandId === input.commandId,
      };
    },
  );

  const recordRun: McpLaunchReceipts["Service"]["recordRun"] = Effect.fn(
    "McpLaunchReceipts.recordRun",
  )(function* (input) {
    yield* sql`
      UPDATE mcp_launch_receipts
      SET run_id = COALESCE(run_id, ${input.runId})
      WHERE principal_scope = ${input.principalScope}
        AND client_request_id = ${input.clientRequestId}
        AND command_id = ${input.commandId}
    `.pipe(Effect.mapError(toPersistenceSqlError("McpLaunchReceipts.recordRun")));
  });

  const release: McpLaunchReceipts["Service"]["release"] = Effect.fn("McpLaunchReceipts.release")(
    function* (input) {
      yield* sql`
        DELETE FROM mcp_launch_receipts
        WHERE principal_scope = ${input.principalScope}
          AND client_request_id = ${input.clientRequestId}
          AND command_id = ${input.commandId}
          AND run_id IS NULL
      `.pipe(Effect.mapError(toPersistenceSqlError("McpLaunchReceipts.release")));
    },
  );

  return McpLaunchReceipts.of({ get, claim, recordRun, release, pruneExpired });
});

export const layer = Layer.effect(McpLaunchReceipts, make);
