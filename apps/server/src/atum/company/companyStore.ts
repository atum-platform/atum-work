/**
 * Durable SQLite store for Company Door action idempotency, request resolvers,
 * and member-erasure redaction (`007_CompanyDoor.ts`).
 */
import type { CommandId, RunId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import type { CompanyWorkRole } from "./companyProtocol.ts";

export type CompanyActionKind = "reply" | "deny" | "stop";
export type CompanyActionState = "pending" | "recorded";

export interface CompanyActionRow {
  readonly key: string;
  readonly ticketId: string;
  readonly actionId: string;
  readonly kind: CompanyActionKind;
  readonly threadId: ThreadId;
  readonly requestId: RuntimeRequestId | null;
  readonly runId: RunId | null;
  readonly bodySha256: string;
  readonly commandId: CommandId;
  readonly state: CompanyActionState;
  readonly outcomeJson: string | null;
  readonly actorRef: string | null;
  readonly actorRole: CompanyWorkRole | null;
  readonly recordedAt: string;
}

export interface CompanyRequestResolverRow {
  readonly requestId: RuntimeRequestId;
  readonly threadId: ThreadId;
  readonly ticketId: string;
  readonly actorRef: string | null;
  readonly actorRole: CompanyWorkRole;
  readonly decision: string;
  readonly resolvedAt: string;
}

export class CompanyStoreError extends Schema.TaggedError<CompanyStoreError>()(
  "CompanyStoreError",
  {
    operation: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export interface CompanyDoorStoreShape {
  readonly getAction: (key: string) => Effect.Effect<CompanyActionRow | null, CompanyStoreError>;
  readonly insertPendingAction: (input: {
    readonly key: string;
    readonly ticketId: string;
    readonly actionId: string;
    readonly kind: CompanyActionKind;
    readonly threadId: ThreadId;
    readonly requestId: RuntimeRequestId | null;
    readonly runId: RunId | null;
    readonly bodySha256: string;
    readonly commandId: CommandId;
    readonly actorRef: string | null;
    readonly actorRole: CompanyWorkRole | null;
    readonly recordedAt?: string;
  }) => Effect.Effect<void, CompanyStoreError>;
  readonly recordActionOutcome: (input: {
    readonly key: string;
    readonly outcomeJson: string;
    readonly actorRef?: string | null;
    readonly actorRole?: CompanyWorkRole | null;
    readonly recordedAt?: string;
  }) => Effect.Effect<void, CompanyStoreError>;

  readonly recordRequestResolver: (input: {
    readonly requestId: RuntimeRequestId;
    readonly threadId: ThreadId;
    readonly ticketId: string;
    readonly actorRef: string | null;
    readonly actorRole: CompanyWorkRole;
    readonly decision: string;
    readonly resolvedAt?: string;
  }) => Effect.Effect<void, CompanyStoreError>;
  readonly getRequestResolver: (
    requestId: RuntimeRequestId,
  ) => Effect.Effect<CompanyRequestResolverRow | null, CompanyStoreError>;
  readonly getRequestResolversByIds: (
    requestIds: ReadonlyArray<RuntimeRequestId>,
  ) => Effect.Effect<ReadonlyMap<RuntimeRequestId, CompanyRequestResolverRow>, CompanyStoreError>;

  /**
   * Durably record member erasure and scrub `actor_ref` to NULL across company door tables.
   */
  readonly recordMemberErased: (
    memberRef: string,
    erasedAt?: string,
  ) => Effect.Effect<void, CompanyStoreError>;
  readonly listErasedMembers: () => Effect.Effect<ReadonlySet<string>, CompanyStoreError>;
  readonly isMemberErased: (memberRef: string) => Effect.Effect<boolean, CompanyStoreError>;
}

export class CompanyDoorStore extends Context.Service<CompanyDoorStore, CompanyDoorStoreShape>()(
  "t3/atum/company/companyStore/CompanyDoorStore",
) {}

interface RawCompanyActionRow {
  readonly key: string;
  readonly ticket_id: string;
  readonly action_id: string;
  readonly kind: string;
  readonly thread_id: string;
  readonly request_id: string | null;
  readonly run_id: string | null;
  readonly body_sha256: string;
  readonly command_id: string;
  readonly state: string;
  readonly outcome: string | null;
  readonly actor_ref: string | null;
  readonly actor_role: string | null;
  readonly recorded_at: string;
}

interface RawCompanyResolverRow {
  readonly request_id: string;
  readonly thread_id: string;
  readonly ticket_id: string;
  readonly actor_ref: string | null;
  readonly actor_role: string;
  readonly decision: string;
  readonly resolved_at: string;
}

function toActionRow(row: RawCompanyActionRow): CompanyActionRow {
  return {
    key: row.key,
    ticketId: row.ticket_id,
    actionId: row.action_id,
    kind: row.kind as CompanyActionKind,
    threadId: row.thread_id as ThreadId,
    requestId: row.request_id === null ? null : (row.request_id as RuntimeRequestId),
    runId: row.run_id === null ? null : (row.run_id as RunId),
    bodySha256: row.body_sha256,
    commandId: row.command_id as CommandId,
    state: row.state === "recorded" ? "recorded" : "pending",
    outcomeJson: row.outcome,
    actorRef: row.actor_ref,
    actorRole: (row.actor_role as CompanyWorkRole | null) ?? null,
    recordedAt: row.recorded_at,
  };
}

function toResolverRow(row: RawCompanyResolverRow): CompanyRequestResolverRow {
  return {
    requestId: row.request_id as RuntimeRequestId,
    threadId: row.thread_id as ThreadId,
    ticketId: row.ticket_id,
    actorRef: row.actor_ref,
    actorRole: row.actor_role as CompanyWorkRole,
    decision: row.decision,
    resolvedAt: row.resolved_at,
  };
}

function encodeStringArrayJson(values: ReadonlyArray<string>): string {
  return JSON.stringify(values);
}

export const makeCompanyDoorStore = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const nowIso = DateTime.now.pipe(Effect.map(DateTime.formatIso));

  // A dispatch can finish after the erasure receipt. Check the tombstone in the
  // write statement itself so late results cannot restore erased attribution.
  const liveRef = (ref: string | null) =>
    sql`CASE WHEN EXISTS (
      SELECT 1 FROM atum_company_erased_members WHERE member_ref = ${ref}
    ) THEN NULL ELSE ${ref} END`;

  const mapErr =
    (operation: string) =>
    (cause: unknown): CompanyStoreError =>
      new CompanyStoreError({ operation, cause });

  return CompanyDoorStore.of({
    getAction: Effect.fn("CompanyDoorStore.getAction")(
      function* (key: string) {
        const rows = yield* sql<RawCompanyActionRow>`
          SELECT key, ticket_id, action_id, kind, thread_id, request_id, run_id,
                 body_sha256, command_id, state, outcome, actor_ref, actor_role, recorded_at
          FROM atum_company_actions
          WHERE key = ${key}
          LIMIT 1
        `;
        return rows[0] === undefined ? null : toActionRow(rows[0]);
      },
      Effect.mapError(mapErr("getAction")),
    ),

    insertPendingAction: Effect.fn("CompanyDoorStore.insertPendingAction")(
      function* (input) {
        const recordedAt = input.recordedAt ?? (yield* nowIso);
        yield* sql`
          INSERT INTO atum_company_actions (
            key, ticket_id, action_id, kind, thread_id, request_id, run_id,
            body_sha256, command_id, state, outcome, actor_ref, actor_role, recorded_at
          ) VALUES (
            ${input.key},
            ${input.ticketId},
            ${input.actionId},
            ${input.kind},
            ${input.threadId},
            ${input.requestId},
            ${input.runId},
            ${input.bodySha256},
            ${input.commandId},
            'pending',
            NULL,
            ${liveRef(input.actorRef)},
            ${input.actorRole},
            ${recordedAt}
          )
        `;
      },
      Effect.mapError(mapErr("insertPendingAction")),
    ),

    recordActionOutcome: Effect.fn("CompanyDoorStore.recordActionOutcome")(
      function* (input) {
        const recordedAt = input.recordedAt ?? (yield* nowIso);
        if (input.actorRef !== undefined || input.actorRole !== undefined) {
          yield* sql`
            UPDATE atum_company_actions
            SET state = 'recorded',
                outcome = ${input.outcomeJson},
                actor_ref = ${input.actorRef === undefined ? sql`actor_ref` : liveRef(input.actorRef)},
                actor_role = COALESCE(${input.actorRole ?? null}, actor_role),
                recorded_at = ${recordedAt}
            WHERE key = ${input.key}
          `;
        } else {
          yield* sql`
            UPDATE atum_company_actions
            SET state = 'recorded',
                outcome = ${input.outcomeJson},
                recorded_at = ${recordedAt}
            WHERE key = ${input.key}
          `;
        }
      },
      Effect.mapError(mapErr("recordActionOutcome")),
    ),

    recordRequestResolver: Effect.fn("CompanyDoorStore.recordRequestResolver")(
      function* (input) {
        const resolvedAt = input.resolvedAt ?? (yield* nowIso);
        yield* sql`
          INSERT OR REPLACE INTO atum_company_request_resolvers (
            request_id, thread_id, ticket_id, actor_ref, actor_role, decision, resolved_at
          ) VALUES (
            ${input.requestId},
            ${input.threadId},
            ${input.ticketId},
            ${liveRef(input.actorRef)},
            ${input.actorRole},
            ${input.decision},
            ${resolvedAt}
          )
        `;
      },
      Effect.mapError(mapErr("recordRequestResolver")),
    ),

    getRequestResolver: Effect.fn("CompanyDoorStore.getRequestResolver")(
      function* (requestId: RuntimeRequestId) {
        const rows = yield* sql<RawCompanyResolverRow>`
          SELECT request_id, thread_id, ticket_id, actor_ref, actor_role, decision, resolved_at
          FROM atum_company_request_resolvers
          WHERE request_id = ${requestId}
          LIMIT 1
        `;
        return rows[0] === undefined ? null : toResolverRow(rows[0]);
      },
      Effect.mapError(mapErr("getRequestResolver")),
    ),

    getRequestResolversByIds: Effect.fn("CompanyDoorStore.getRequestResolversByIds")(
      function* (requestIds: ReadonlyArray<RuntimeRequestId>) {
        if (requestIds.length === 0) {
          return new Map<RuntimeRequestId, CompanyRequestResolverRow>();
        }
        const rows = yield* sql<RawCompanyResolverRow>`
          SELECT request_id, thread_id, ticket_id, actor_ref, actor_role, decision, resolved_at
          FROM atum_company_request_resolvers
          WHERE request_id IN (SELECT value FROM json_each(${encodeStringArrayJson(requestIds)}))
        `;
        return new Map<RuntimeRequestId, CompanyRequestResolverRow>(
          rows.map((row) => [row.request_id as RuntimeRequestId, toResolverRow(row)]),
        );
      },
      Effect.mapError(mapErr("getRequestResolversByIds")),
    ),

    recordMemberErased: Effect.fn("CompanyDoorStore.recordMemberErased")(
      function* (memberRef: string, erasedAtInput?: string) {
        const erasedAt = erasedAtInput ?? (yield* nowIso);
        yield* sql`
          INSERT OR IGNORE INTO atum_company_erased_members (member_ref, erased_at)
          VALUES (${memberRef}, ${erasedAt})
        `;
        // Scrub stored attribution in company door ledger tables immediately.
        yield* sql`
          UPDATE atum_company_actions
          SET actor_ref = NULL
          WHERE actor_ref = ${memberRef}
        `;
        yield* sql`
          UPDATE atum_company_request_resolvers
          SET actor_ref = NULL
          WHERE actor_ref = ${memberRef}
        `;
      },
      sql.withTransaction,
      Effect.mapError(mapErr("recordMemberErased")),
    ),

    listErasedMembers: Effect.fn("CompanyDoorStore.listErasedMembers")(
      function* () {
        const rows = yield* sql<{ readonly member_ref: string }>`
          SELECT member_ref FROM atum_company_erased_members
        `;
        return new Set(rows.map((row) => row.member_ref));
      },
      Effect.mapError(mapErr("listErasedMembers")),
    ),

    isMemberErased: Effect.fn("CompanyDoorStore.isMemberErased")(
      function* (memberRef: string) {
        const rows = yield* sql<{ readonly member_ref: string }>`
          SELECT member_ref
          FROM atum_company_erased_members
          WHERE member_ref = ${memberRef}
          LIMIT 1
        `;
        return rows.length > 0;
      },
      Effect.mapError(mapErr("isMemberErased")),
    ),
  });
});

export const layer = Layer.effect(CompanyDoorStore, makeCompanyDoorStore);
