/** Request/response bridge over expo-brownfield messaging with generation tagging and redaction. */

import * as Schema from "effect/Schema";

import {
  ATUM_CREDENTIAL_FAILURE_CODES,
  ATUM_CREDENTIAL_ISSUE_REASONS,
  ATUM_TRANSPORT_FAILURE_CODES,
  type AtumCredentialFailureCode,
  type AtumCredentialIssueReason,
  type AtumMobilePeersSnapshot,
  type AtumTransportFailureCode,
  NonNegativeSafeIntSchema,
  parseAtumMobilePeersSnapshot,
  validateAtumPeerHttpOrigin,
} from "./peers.logic";

export interface BrownfieldMessagingTransport {
  sendMessage(message: Record<string, unknown>): void;
  addMessageListener(listener: (message: unknown) => void): () => void;
}

/** Validated probe outcome sent directly on `peers.issueCredential`. */
export interface ProbeOutcome {
  readonly kind: "session_expired" | "credential_unusable";
  readonly eventId: number;
}

export interface IssuePeerCredentialRequest {
  readonly deviceServiceId: string;
  readonly environmentId: string | null;
  readonly reason: AtumCredentialIssueReason;
  readonly probeOutcome?: ProbeOutcome;
}

export interface IssuedPeerCredential {
  readonly bootstrapToken: string;
  readonly expiresAtMs: number;
  readonly environmentId: string;
  readonly httpBaseUrl: string;
  readonly deviceServiceId: string;
  readonly enrollmentEpoch: number;
  readonly routeEpoch: number | null;
}

export type IssuePeerCredentialReply =
  | { readonly ok: true; readonly credential: IssuedPeerCredential }
  | { readonly ok: false; readonly code: AtumCredentialFailureCode };

export interface AtumAccountTeardownEvent {
  readonly generation: number;
}

export interface AtumHostBridgeOptions {
  readonly transport: BrownfieldMessagingTransport;
  readonly initialGeneration: number;
  readonly requestTimeoutMs?: number;
  readonly teardownTimeoutMs?: number;
  readonly onDiagnostic?: (event: { readonly kind: string; readonly code: string }) => void;
}

export interface AtumHostBridge {
  readonly getGeneration: () => number;
  readonly setGeneration: (nextGeneration: number) => void;
  readonly getPeers: (options?: {
    readonly forceRefresh?: boolean;
  }) => Promise<AtumMobilePeersSnapshot>;
  readonly subscribePeers: (listener: (snapshot: AtumMobilePeersSnapshot) => void) => () => void;
  readonly issueCredential: (
    request: IssuePeerCredentialRequest,
  ) => Promise<IssuePeerCredentialReply>;
  readonly reportTransportFailed: (input: {
    readonly environmentId: string;
    readonly code: AtumTransportFailureCode;
  }) => void;
  readonly requestAccountCleanup: (reason: "owner_mismatch") => void;
  /**
   * Swift `WorkPeerBridge.requireReconnect(generation:deviceServiceId:environmentId:)`: native
   * records the revocation in its own per-Mac policy even though JS requests no issuance, so no
   * automatic exchange can follow until a native-confirmed Reconnect.
   */
  readonly reportReconnectRequired: (input: {
    readonly deviceServiceId: string;
    readonly environmentId: string;
  }) => void;
  readonly onAccountTeardown: (
    handler: (event: AtumAccountTeardownEvent) => Promise<void> | void,
  ) => () => void;
  readonly dispose: () => void;
}

const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const USER_RECONNECT_TIMEOUT_MS = 60_000;
const DEFAULT_TEARDOWN_TIMEOUT_MS = 500;

const CREDENTIAL_ISSUE_REASON_SET: ReadonlySet<string> = new Set(ATUM_CREDENTIAL_ISSUE_REASONS);
const TRANSPORT_FAILURE_CODE_SET: ReadonlySet<string> = new Set(ATUM_TRANSPORT_FAILURE_CODES);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export class AtumHostBridgeError extends Schema.TaggedError<AtumHostBridgeError>()(
  "AtumHostBridgeError",
  {
    code: Schema.Literals([
      "stale_generation",
      "timeout",
      "invalid_reply",
      "disposed",
      "invalid_request",
    ]),
    message: Schema.String,
  },
) {}

const isAtumHostBridgeError = Schema.is(AtumHostBridgeError);

const NonEmptyStringSchema = Schema.String.check(Schema.makeFilter((s) => s.trim().length > 0));

const AtumPeerOriginSchema = Schema.String.check(
  Schema.makeFilter((s) => validateAtumPeerHttpOrigin(s) !== null),
);

const IssueCredentialReplySchema = Schema.Union([
  Schema.Struct({
    ok: Schema.Literal(true),
    credential: Schema.Struct({
      bootstrapToken: NonEmptyStringSchema,
      expiresAtMs: NonNegativeSafeIntSchema,
      environmentId: NonEmptyStringSchema,
      httpBaseUrl: AtumPeerOriginSchema,
      deviceServiceId: NonEmptyStringSchema,
      enrollmentEpoch: NonNegativeSafeIntSchema,
      routeEpoch: NonNegativeSafeIntSchema,
    }),
  }),
  Schema.Struct({
    ok: Schema.Literal(false),
    code: Schema.Literals(ATUM_CREDENTIAL_FAILURE_CODES),
  }),
]);

const decodeIssueCredentialReply = Schema.decodeUnknownOption(IssueCredentialReplySchema);

function parseIssueCredentialReply(
  raw: unknown,
  request: IssuePeerCredentialRequest,
): IssuePeerCredentialReply {
  const decoded = decodeIssueCredentialReply(raw);
  if (decoded._tag === "None") {
    return { ok: false, code: "unavailable" };
  }
  const reply = decoded.value;
  if (!reply.ok) {
    return { ok: false, code: reply.code };
  }
  const cred = reply.credential;
  const environmentId = cred.environmentId.trim();
  const deviceServiceId = cred.deviceServiceId.trim();
  const httpBaseUrl = validateAtumPeerHttpOrigin(cred.httpBaseUrl);
  if (
    httpBaseUrl === null ||
    deviceServiceId !== request.deviceServiceId ||
    (request.environmentId !== null && environmentId !== request.environmentId)
  ) {
    return { ok: false, code: "unavailable" };
  }
  return {
    ok: true,
    credential: {
      bootstrapToken: cred.bootstrapToken,
      expiresAtMs: cred.expiresAtMs,
      environmentId,
      httpBaseUrl,
      deviceServiceId,
      enrollmentEpoch: cred.enrollmentEpoch,
      routeEpoch: cred.routeEpoch,
    },
  };
}

interface PendingRequest {
  readonly id: string;
  readonly op: string;
  readonly generation: number;
  readonly resolve: (payload: unknown) => void;
  readonly reject: (error: AtumHostBridgeError) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

export function createAtumHostBridge(options: AtumHostBridgeOptions): AtumHostBridge {
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const teardownTimeoutMs = options.teardownTimeoutMs ?? DEFAULT_TEARDOWN_TIMEOUT_MS;

  let currentGeneration = options.initialGeneration;
  let latest: AtumMobilePeersSnapshot | null = null;
  let nextRequestSeq = 0;
  let disposed = false;
  let retired = false;

  const pending = new Map<string, PendingRequest>();
  const peerListeners = new Set<(snapshot: AtumMobilePeersSnapshot) => void>();
  const teardownHandlers = new Set<(event: AtumAccountTeardownEvent) => Promise<void> | void>();

  const rejectAllPending = (code: "stale_generation" | "disposed", message: string): void => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new AtumHostBridgeError({ code, message }));
    }
    pending.clear();
  };

  const acceptSnapshot = (raw: unknown): AtumMobilePeersSnapshot | null => {
    const parsed = parseAtumMobilePeersSnapshot(raw);
    if (parsed.generation !== currentGeneration) {
      return null;
    }
    if (latest !== null && parsed.seq <= latest.seq) {
      return null;
    }
    latest = parsed;
    return parsed;
  };

  const handleTeardownMessage = (msg: Record<string, unknown>): void => {
    retired = true;
    unsubscribeTransport();
    peerListeners.clear();
    latest = null;
    const gen = isNonNegativeSafeInt(msg.generation) ? msg.generation : currentGeneration;
    const replyId = typeof msg.id === "string" ? msg.id : undefined;

    // Bump generation immediately so no stale requests/snapshots can complete.
    if (gen > currentGeneration) {
      currentGeneration = gen;
      latest = null;
    }
    rejectAllPending("stale_generation", "Account teardown invalidated pending bridge requests.");

    const handlers = [...teardownHandlers];
    teardownHandlers.clear();
    const runAll = Promise.allSettled(
      handlers.map(async (handler) => {
        await handler({ generation: gen });
      }),
    );

    let timer: ReturnType<typeof setTimeout> | null = null;
    const bounded = Promise.race([
      runAll.then((results) => results.every((result) => result.status === "fulfilled")),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), teardownTimeoutMs);
      }),
    ]);

    void bounded.then((completedInTime) => {
      if (timer !== null) clearTimeout(timer);
      if (disposed) return;
      options.transport.sendMessage({
        ...(replyId !== undefined ? { id: replyId } : {}),
        op: "account.teardown.ack",
        generation: gen,
        ok: completedInTime,
      });
    });
  };

  const unsubscribeTransport = options.transport.addMessageListener((raw) => {
    if (disposed || retired || !isRecord(raw)) return;

    // Account teardown is accepted for current or newer generation.
    if (raw.op === "account.teardown") {
      if (!isNonNegativeSafeInt(raw.generation) || raw.generation < currentGeneration) {
        return;
      }
      handleTeardownMessage(raw);
      return;
    }

    // Response to an outstanding request
    if (typeof raw.replyTo === "string" || typeof raw.id === "string") {
      const matchId = typeof raw.replyTo === "string" ? raw.replyTo : (raw.id as string);
      const entry = pending.get(matchId);
      if (entry !== undefined) {
        if (raw.generation !== entry.generation) {
          // Drop replies stamped with a foreign generation.
          return;
        }
        clearTimeout(entry.timer);
        pending.delete(matchId);
        if (entry.generation !== currentGeneration) {
          entry.reject(
            new AtumHostBridgeError({
              code: "stale_generation",
              message: "Bridge generation advanced before reply arrived.",
            }),
          );
          return;
        }
        const payload = "payload" in raw ? raw.payload : raw;
        entry.resolve(payload);
        return;
      }
    }

    // Unsolicited discovery snapshot push (`atum.work.peers/1`)
    if (raw.op === "peers.snapshot" && raw.generation !== currentGeneration) return;
    const maybeSnapshot = raw.op === "peers.snapshot" && isRecord(raw.payload) ? raw.payload : raw;
    if (isRecord(maybeSnapshot) && maybeSnapshot.contract === "atum.work.peers/1") {
      try {
        const snapshot = acceptSnapshot(maybeSnapshot);
        if (snapshot !== null) {
          for (const listener of peerListeners) {
            listener(snapshot);
          }
        }
      } catch {
        options.onDiagnostic?.({ kind: "peers_snapshot_rejected", code: "invalid_dto" });
      }
    }
  });

  const sendRequest = (
    op: string,
    body: Record<string, unknown>,
    timeoutMs: number = requestTimeoutMs,
  ): Promise<unknown> => {
    if (disposed || retired) {
      return Promise.reject(
        new AtumHostBridgeError({ code: "disposed", message: "Atum host bridge is disposed." }),
      );
    }
    const generation = currentGeneration;
    nextRequestSeq += 1;
    const id = `atum-req-${generation}-${nextRequestSeq}`;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(
          new AtumHostBridgeError({ code: "timeout", message: `Bridge request ${op} timed out.` }),
        );
      }, timeoutMs);

      pending.set(id, {
        id,
        op,
        generation,
        resolve,
        reject,
        timer,
      });
      try {
        options.transport.sendMessage({
          id,
          op,
          generation,
          ...body,
        });
      } catch {
        clearTimeout(timer);
        pending.delete(id);
        reject(
          new AtumHostBridgeError({
            code: "invalid_request",
            message: `Bridge transport failed sending ${op}.`,
          }),
        );
      }
    });
  };

  return {
    getGeneration: () => currentGeneration,

    setGeneration: (nextGeneration) => {
      if (!isNonNegativeSafeInt(nextGeneration)) return;
      if (nextGeneration <= currentGeneration) return;
      currentGeneration = nextGeneration;
      latest = null;
      rejectAllPending("stale_generation", "Account generation changed.");
    },

    getPeers: async (getOptions) => {
      const body = getOptions?.forceRefresh === true ? { forceRefresh: true } : {};
      const raw = await sendRequest("peers.get", body);
      const parsed = parseAtumMobilePeersSnapshot(raw);
      if (disposed || retired || parsed.generation !== currentGeneration) {
        throw new AtumHostBridgeError({
          code: "stale_generation",
          message: "Discovery snapshot generation does not match current generation.",
        });
      }
      if (latest !== null && parsed.seq <= latest.seq) return latest;
      latest = parsed;
      return parsed;
    },

    subscribePeers: (listener) => {
      peerListeners.add(listener);
      return () => {
        peerListeners.delete(listener);
      };
    },

    issueCredential: async (request) => {
      if (!CREDENTIAL_ISSUE_REASON_SET.has(request.reason)) {
        return { ok: false, code: "unavailable" };
      }
      if (!request.deviceServiceId.trim() || !request.environmentId?.trim()) {
        return { ok: false, code: "unavailable" };
      }
      let probeOutcome: ProbeOutcome | undefined;
      if (request.probeOutcome !== undefined) {
        if (
          (request.probeOutcome.kind !== "session_expired" &&
            request.probeOutcome.kind !== "credential_unusable") ||
          !isNonNegativeSafeInt(request.probeOutcome.eventId)
        ) {
          return { ok: false, code: "unavailable" };
        }
        probeOutcome = {
          kind: request.probeOutcome.kind,
          eventId: request.probeOutcome.eventId,
        };
      }
      try {
        const generation = currentGeneration;
        const timeoutMs =
          request.reason === "user_reconnect" && options.requestTimeoutMs === undefined
            ? USER_RECONNECT_TIMEOUT_MS
            : requestTimeoutMs;
        const raw = await sendRequest(
          "peers.issueCredential",
          {
            deviceServiceId: request.deviceServiceId,
            environmentId: request.environmentId,
            reason: request.reason,
            ...(probeOutcome !== undefined ? { probeOutcome } : {}),
          },
          timeoutMs,
        );
        if (disposed || retired || generation !== currentGeneration)
          return { ok: false, code: "stale_generation" };
        return parseIssueCredentialReply(raw, request);
      } catch (error) {
        if (isAtumHostBridgeError(error) && error.code === "stale_generation") {
          return { ok: false, code: "stale_generation" };
        }
        return { ok: false, code: "unavailable" };
      }
    },

    reportTransportFailed: (input) => {
      if (disposed || retired) return;
      const code = TRANSPORT_FAILURE_CODE_SET.has(input.code) ? input.code : "unreachable";
      options.transport.sendMessage({
        op: "transport.failed",
        generation: currentGeneration,
        environmentId: input.environmentId,
        code,
      });
    },

    requestAccountCleanup: (reason) => {
      if (disposed || retired) return;
      options.transport.sendMessage({
        op: "account.cleanupRequired",
        generation: currentGeneration,
        reason,
      });
    },

    reportReconnectRequired: (input) => {
      if (disposed || retired) return;
      if (input.deviceServiceId.trim().length === 0 || input.environmentId.trim().length === 0)
        return;
      options.transport.sendMessage({
        op: "peers.requireReconnect",
        generation: currentGeneration,
        deviceServiceId: input.deviceServiceId,
        environmentId: input.environmentId,
      });
    },

    onAccountTeardown: (handler) => {
      teardownHandlers.add(handler);
      return () => {
        teardownHandlers.delete(handler);
      };
    },

    dispose: () => {
      if (disposed) return;
      disposed = true;
      if (!retired) unsubscribeTransport();
      rejectAllPending("disposed", "Atum host bridge was disposed.");
      peerListeners.clear();
      teardownHandlers.clear();
    },
  };
}
