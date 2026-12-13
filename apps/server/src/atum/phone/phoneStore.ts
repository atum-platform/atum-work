import type { CommandId, MessageId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

export type PhoneActionKind = "reply" | "answer" | "decision";
export type PhoneActionState = "pending" | "recorded";
export type PhoneOwnerIntakeKind = "owner_view" | "atum_phone";

export interface PhoneActionRow {
  readonly key: string;
  readonly kind: PhoneActionKind;
  readonly threadId: ThreadId;
  readonly requestId: RuntimeRequestId | null;
  readonly bodySha256: string;
  readonly commandId: CommandId;
  readonly state: PhoneActionState;
  readonly outcomeJson: string | null;
  readonly recordedAt: string;
}

export interface StoredApprovalEvidence {
  readonly requestId: RuntimeRequestId;
  readonly threadId: ThreadId;
  readonly canonical: string;
  readonly sha256: string;
  readonly createdAt: string;
}

export class PhoneStoreError extends Schema.TaggedError<PhoneStoreError>()("PhoneStoreError", {
  operation: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

export const PHONE_ACTION_MIN_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export interface PhoneDoorStoreShape {
  readonly getAction: (key: string) => Effect.Effect<PhoneActionRow | null, PhoneStoreError>;
  readonly insertPendingAction: (input: {
    readonly key: string;
    readonly kind: PhoneActionKind;
    readonly threadId: ThreadId;
    readonly requestId: RuntimeRequestId | null;
    readonly bodySha256: string;
    readonly commandId: CommandId;
    readonly recordedAt?: string;
  }) => Effect.Effect<void, PhoneStoreError>;
  readonly recordActionOutcome: (input: {
    readonly key: string;
    readonly outcomeJson: string;
    readonly recordedAt?: string;
  }) => Effect.Effect<void, PhoneStoreError>;
  readonly hasRecordedActionForPhoneRequest: (input: {
    readonly phoneId: string;
    readonly threadId: ThreadId;
    readonly requestId: RuntimeRequestId;
  }) => Effect.Effect<boolean, PhoneStoreError>;
  readonly pruneExpiredActions: (input: {
    readonly nowMs: number;
    readonly hasNativeReceipt: (commandId: CommandId) => Effect.Effect<boolean, never>;
  }) => Effect.Effect<number, PhoneStoreError>;

  readonly saveApprovalEvidence: (input: {
    readonly requestId: RuntimeRequestId;
    readonly threadId: ThreadId;
    readonly canonical: string;
    readonly sha256: string;
    readonly createdAt?: string;
  }) => Effect.Effect<void, PhoneStoreError>;
  readonly getApprovalEvidence: (
    requestId: RuntimeRequestId,
  ) => Effect.Effect<StoredApprovalEvidence | null, PhoneStoreError>;
  readonly getApprovalEvidenceByRequestIds: (
    requestIds: ReadonlyArray<RuntimeRequestId>,
  ) => Effect.Effect<ReadonlyMap<RuntimeRequestId, StoredApprovalEvidence>, PhoneStoreError>;

  readonly saveQuestionSupport: (input: {
    readonly requestId: RuntimeRequestId;
    readonly threadId: ThreadId;
    readonly phoneAnswerable: boolean;
    readonly createdAt?: string;
  }) => Effect.Effect<void, PhoneStoreError>;
  readonly isQuestionMarkedAnswerable: (
    requestId: RuntimeRequestId,
  ) => Effect.Effect<boolean, PhoneStoreError>;
  readonly getQuestionSupportByRequestIds: (
    requestIds: ReadonlyArray<RuntimeRequestId>,
  ) => Effect.Effect<ReadonlyMap<RuntimeRequestId, boolean>, PhoneStoreError>;

  readonly recordOwnerIntake: (input: {
    readonly threadId: ThreadId;
    readonly messageId: MessageId;
    readonly intake: PhoneOwnerIntakeKind;
    readonly recordedAt?: string;
  }) => Effect.Effect<void, PhoneStoreError>;
  readonly getOwnerIntake: (
    threadId: ThreadId,
    messageId: MessageId,
  ) => Effect.Effect<PhoneOwnerIntakeKind | null, PhoneStoreError>;
  readonly getOwnerIntakeByThread: (
    threadIds: ReadonlyArray<ThreadId>,
  ) => Effect.Effect<ReadonlyMap<string, PhoneOwnerIntakeKind>, PhoneStoreError>;
}

export class PhoneDoorStore extends Context.Service<PhoneDoorStore, PhoneDoorStoreShape>()(
  "t3/atum/phone/phoneStore/PhoneDoorStore",
) {}

export function ownerIntakeLookupKey(threadId: string, messageId: string): string {
  return `${threadId}\u0000${messageId}`;
}

function encodeStringArrayJson(values: ReadonlyArray<string>): string {
  return JSON.stringify(values);
}

interface RawActionRow {
  readonly key: string;
  readonly kind: string;
  readonly thread_id: string;
  readonly request_id: string | null;
  readonly body_sha256: string;
  readonly command_id: string;
  readonly state: string;
  readonly outcome: string | null;
  readonly recorded_at: string;
}

function toPhoneActionRow(row: RawActionRow): PhoneActionRow {
  return {
    key: row.key,
    kind: row.kind as PhoneActionKind,
    threadId: row.thread_id as ThreadId,
    requestId: row.request_id === null ? null : (row.request_id as RuntimeRequestId),
    bodySha256: row.body_sha256,
    commandId: row.command_id as CommandId,
    state: row.state === "recorded" ? "recorded" : "pending",
    outcomeJson: row.outcome,
    recordedAt: row.recorded_at,
  };
}

export const makePhoneDoorStore = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const nowIso = DateTime.now.pipe(Effect.map(DateTime.formatIso));

  const mapErr =
    (operation: string) =>
    (cause: unknown): PhoneStoreError =>
      new PhoneStoreError({ operation, cause });

  return PhoneDoorStore.of({
    getAction: Effect.fn("PhoneDoorStore.getAction")(
      function* (key: string) {
        const rows = yield* sql<RawActionRow>`
          SELECT key, kind, thread_id, request_id, body_sha256, command_id, state, outcome, recorded_at
          FROM atum_phone_actions
          WHERE key = ${key}
          LIMIT 1
        `;
        return rows[0] === undefined ? null : toPhoneActionRow(rows[0]);
      },
      Effect.mapError(mapErr("getAction")),
    ),

    insertPendingAction: Effect.fn("PhoneDoorStore.insertPendingAction")(
      function* (input) {
        const recordedAt = input.recordedAt ?? (yield* nowIso);
        yield* sql`
          INSERT INTO atum_phone_actions (
            key, kind, thread_id, request_id, body_sha256, command_id, state, outcome, recorded_at
          ) VALUES (
            ${input.key},
            ${input.kind},
            ${input.threadId},
            ${input.requestId},
            ${input.bodySha256},
            ${input.commandId},
            'pending',
            NULL,
            ${recordedAt}
          )
        `;
      },
      Effect.mapError(mapErr("insertPendingAction")),
    ),

    recordActionOutcome: Effect.fn("PhoneDoorStore.recordActionOutcome")(
      function* (input) {
        const recordedAt = input.recordedAt ?? (yield* nowIso);
        yield* sql`
          UPDATE atum_phone_actions
          SET state = 'recorded', outcome = ${input.outcomeJson}, recorded_at = ${recordedAt}
          WHERE key = ${input.key}
        `;
      },
      Effect.mapError(mapErr("recordActionOutcome")),
    ),

    hasRecordedActionForPhoneRequest: Effect.fn("PhoneDoorStore.hasRecordedActionForPhoneRequest")(
      function* ({ phoneId, threadId, requestId }) {
        const rows = yield* sql<{ readonly key: string }>`
          SELECT key
          FROM atum_phone_actions
          WHERE thread_id = ${threadId}
            AND request_id = ${requestId}
            AND state = 'recorded'
            AND key LIKE ${`${phoneId}:%`}
          LIMIT 1
        `;
        return rows.length > 0;
      },
      Effect.mapError(mapErr("hasRecordedActionForPhoneRequest")),
    ),

    pruneExpiredActions: Effect.fn("PhoneDoorStore.pruneExpiredActions")(
      function* ({ nowMs, hasNativeReceipt }) {
        const cutoffIso = DateTime.formatIso(
          DateTime.makeUnsafe(nowMs - PHONE_ACTION_MIN_RETENTION_MS),
        );
        const candidates = yield* sql<{ readonly key: string; readonly command_id: string }>`
          SELECT key, command_id
          FROM atum_phone_actions
          WHERE state = 'recorded'
            AND recorded_at < ${cutoffIso}
        `;
        let pruned = 0;
        for (const row of candidates) {
          const receiptStillExists = yield* hasNativeReceipt(row.command_id as CommandId);
          if (receiptStillExists) continue;
          yield* sql`DELETE FROM atum_phone_actions WHERE key = ${row.key}`;
          pruned += 1;
        }
        return pruned;
      },
      Effect.mapError(mapErr("pruneExpiredActions")),
    ),

    saveApprovalEvidence: Effect.fn("PhoneDoorStore.saveApprovalEvidence")(
      function* (input) {
        const createdAt = input.createdAt ?? (yield* nowIso);
        yield* sql`
          INSERT OR REPLACE INTO atum_phone_approval_evidence (
            request_id, thread_id, canonical_json, sha256, created_at
          ) VALUES (
            ${input.requestId},
            ${input.threadId},
            ${input.canonical},
            ${input.sha256},
            ${createdAt}
          )
        `;
      },
      Effect.mapError(mapErr("saveApprovalEvidence")),
    ),

    getApprovalEvidence: Effect.fn("PhoneDoorStore.getApprovalEvidence")(
      function* (requestId: RuntimeRequestId) {
        const rows = yield* sql<{
          readonly request_id: string;
          readonly thread_id: string;
          readonly canonical_json: string;
          readonly sha256: string;
          readonly created_at: string;
        }>`
          SELECT request_id, thread_id, canonical_json, sha256, created_at
          FROM atum_phone_approval_evidence
          WHERE request_id = ${requestId}
          LIMIT 1
        `;
        return rows[0] === undefined
          ? null
          : {
              requestId: rows[0].request_id as RuntimeRequestId,
              threadId: rows[0].thread_id as ThreadId,
              canonical: rows[0].canonical_json,
              sha256: rows[0].sha256,
              createdAt: rows[0].created_at,
            };
      },
      Effect.mapError(mapErr("getApprovalEvidence")),
    ),

    getApprovalEvidenceByRequestIds: Effect.fn("PhoneDoorStore.getApprovalEvidenceByRequestIds")(
      function* (requestIds: ReadonlyArray<RuntimeRequestId>) {
        if (requestIds.length === 0) {
          return new Map<RuntimeRequestId, StoredApprovalEvidence>();
        }
        const rows = yield* sql<{
          readonly request_id: string;
          readonly thread_id: string;
          readonly canonical_json: string;
          readonly sha256: string;
          readonly created_at: string;
        }>`
          SELECT request_id, thread_id, canonical_json, sha256, created_at
          FROM atum_phone_approval_evidence
          WHERE request_id IN (SELECT value FROM json_each(${encodeStringArrayJson(requestIds)}))
        `;
        return new Map<RuntimeRequestId, StoredApprovalEvidence>(
          rows.map((row) => [
            row.request_id as RuntimeRequestId,
            {
              requestId: row.request_id as RuntimeRequestId,
              threadId: row.thread_id as ThreadId,
              canonical: row.canonical_json,
              sha256: row.sha256,
              createdAt: row.created_at,
            },
          ]),
        );
      },
      Effect.mapError(mapErr("getApprovalEvidenceByRequestIds")),
    ),

    saveQuestionSupport: Effect.fn("PhoneDoorStore.saveQuestionSupport")(
      function* (input) {
        const createdAt = input.createdAt ?? (yield* nowIso);
        yield* sql`
          INSERT OR REPLACE INTO atum_phone_question_support (
            request_id, thread_id, phone_answerable, created_at
          ) VALUES (
            ${input.requestId},
            ${input.threadId},
            ${input.phoneAnswerable ? 1 : 0},
            ${createdAt}
          )
        `;
      },
      Effect.mapError(mapErr("saveQuestionSupport")),
    ),

    isQuestionMarkedAnswerable: Effect.fn("PhoneDoorStore.isQuestionMarkedAnswerable")(
      function* (requestId: RuntimeRequestId) {
        const rows = yield* sql<{ readonly phone_answerable: number }>`
          SELECT phone_answerable
          FROM atum_phone_question_support
          WHERE request_id = ${requestId}
          LIMIT 1
        `;
        return rows[0]?.phone_answerable === 1;
      },
      Effect.mapError(mapErr("isQuestionMarkedAnswerable")),
    ),

    getQuestionSupportByRequestIds: Effect.fn("PhoneDoorStore.getQuestionSupportByRequestIds")(
      function* (requestIds: ReadonlyArray<RuntimeRequestId>) {
        if (requestIds.length === 0) {
          return new Map<RuntimeRequestId, boolean>();
        }
        const rows = yield* sql<{ readonly request_id: string; readonly phone_answerable: number }>`
          SELECT request_id, phone_answerable
          FROM atum_phone_question_support
          WHERE request_id IN (SELECT value FROM json_each(${encodeStringArrayJson(requestIds)}))
        `;
        return new Map<RuntimeRequestId, boolean>(
          rows.map((row) => [row.request_id as RuntimeRequestId, row.phone_answerable === 1]),
        );
      },
      Effect.mapError(mapErr("getQuestionSupportByRequestIds")),
    ),

    recordOwnerIntake: Effect.fn("PhoneDoorStore.recordOwnerIntake")(
      function* (input) {
        const recordedAt = input.recordedAt ?? (yield* nowIso);
        yield* sql`
          INSERT OR IGNORE INTO atum_phone_owner_intake (
            thread_id, message_id, intake, recorded_at
          ) VALUES (
            ${input.threadId},
            ${input.messageId},
            ${input.intake},
            ${recordedAt}
          )
        `;
      },
      Effect.mapError(mapErr("recordOwnerIntake")),
    ),

    getOwnerIntake: Effect.fn("PhoneDoorStore.getOwnerIntake")(
      function* (threadId: ThreadId, messageId: MessageId) {
        const rows = yield* sql<{ readonly intake: string }>`
          SELECT intake
          FROM atum_phone_owner_intake
          WHERE thread_id = ${threadId}
            AND message_id = ${messageId}
          LIMIT 1
        `;
        const intake = rows[0]?.intake;
        return intake === "owner_view" || intake === "atum_phone" ? intake : null;
      },
      Effect.mapError(mapErr("getOwnerIntake")),
    ),

    getOwnerIntakeByThread: Effect.fn("PhoneDoorStore.getOwnerIntakeByThread")(
      function* (threadIds: ReadonlyArray<ThreadId>) {
        const map = new Map<string, PhoneOwnerIntakeKind>();
        if (threadIds.length === 0) return map;
        const rows = yield* sql<{
          readonly thread_id: string;
          readonly message_id: string;
          readonly intake: string;
        }>`
          SELECT thread_id, message_id, intake
          FROM atum_phone_owner_intake
          WHERE thread_id IN (SELECT value FROM json_each(${encodeStringArrayJson(threadIds)}))
        `;
        for (const row of rows) {
          if (row.intake === "owner_view" || row.intake === "atum_phone") {
            map.set(ownerIntakeLookupKey(row.thread_id, row.message_id), row.intake);
          }
        }
        return map;
      },
      Effect.mapError(mapErr("getOwnerIntakeByThread")),
    ),
  });
});

export const layer = Layer.effect(PhoneDoorStore, makePhoneDoorStore);
