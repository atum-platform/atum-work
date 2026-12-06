import { CommandId, MessageId, ProjectId, RunId, ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import { type PersistenceSqlError, toPersistenceSqlError } from "./Errors.ts";

export const MCP_LAUNCH_RECEIPT_TTL_MS = 24 * 60 * 60 * 1_000;

export interface McpLaunchReceipt {
  readonly principalScope: string;
  readonly clientRequestId: string;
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

export interface RecordMcpLaunchReceiptInput {
  readonly principalScope: string;
  readonly clientRequestId: string;
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  readonly projectId: ProjectId;
  readonly runId: RunId | null;
  readonly nowMs: number;
  readonly ttlMs?: number;
}

interface McpLaunchReceiptRow {
  readonly principal_scope: string;
  readonly client_request_id: string;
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
    readonly record: (
      input: RecordMcpLaunchReceiptInput,
    ) => Effect.Effect<McpLaunchReceipt, PersistenceSqlError>;
    readonly pruneExpired: (nowMs: number) => Effect.Effect<void, PersistenceSqlError>;
  }
>()("t3/persistence/McpLaunchReceipts") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const get: McpLaunchReceipts["Service"]["get"] = Effect.fn("McpLaunchReceipts.get")(
    function* (input) {
      const rows = yield* sql<McpLaunchReceiptRow>`
      SELECT
        principal_scope,
        client_request_id,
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
  )(function* (nowMs) {
    yield* sql`
      DELETE FROM mcp_launch_receipts
      WHERE expires_at <= ${nowMs}
    `.pipe(Effect.mapError(toPersistenceSqlError("McpLaunchReceipts.pruneExpired")));
  });

  const record: McpLaunchReceipts["Service"]["record"] = Effect.fn("McpLaunchReceipts.record")(
    function* (input) {
      const ttlMs = input.ttlMs ?? MCP_LAUNCH_RECEIPT_TTL_MS;
      const expiresAtMs = input.nowMs + ttlMs;
      yield* sql`
        DELETE FROM mcp_launch_receipts
        WHERE expires_at <= ${input.nowMs}
      `.pipe(Effect.mapError(toPersistenceSqlError("McpLaunchReceipts.record:prune")));
      yield* sql`
        INSERT INTO mcp_launch_receipts (
          principal_scope,
          client_request_id,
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
          ${input.commandId},
          ${input.threadId},
          ${input.messageId},
          ${input.projectId},
          ${input.runId},
          ${input.nowMs},
          ${expiresAtMs}
        )
        ON CONFLICT (principal_scope, client_request_id) DO UPDATE SET
          run_id = COALESCE(mcp_launch_receipts.run_id, excluded.run_id)
      `.pipe(Effect.mapError(toPersistenceSqlError("McpLaunchReceipts.record:insert")));
      const stored = yield* get({
        principalScope: input.principalScope,
        clientRequestId: input.clientRequestId,
        nowMs: input.nowMs,
      });
      return Option.getOrElse(stored, () => ({
        principalScope: input.principalScope,
        clientRequestId: input.clientRequestId,
        commandId: input.commandId,
        threadId: input.threadId,
        messageId: input.messageId,
        projectId: input.projectId,
        runId: input.runId,
        createdAtMs: input.nowMs,
        expiresAtMs,
      }));
    },
  );

  return McpLaunchReceipts.of({ get, record, pruneExpired });
});

export const layer = Layer.effect(McpLaunchReceipts, make);
