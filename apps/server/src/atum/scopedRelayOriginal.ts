import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import { stableCommandId } from "../mcp/OrchestratorMcpService.ts";
import {
  consentFingerprint,
  ForwardAdmissionError,
  forwardGrantsFile,
  originalGrantWithdrawn,
  savedThreadBinding,
  WITHDRAWAL_RECHECK_MS,
  type ForwardGrant,
} from "../mcp/toolkits/atum/forwardAdmission.ts";
import {
  isTerminalRunStatus,
  type ThreadManagementServiceShape,
} from "../orchestration-v2/ThreadManagementService.ts";
import type * as McpLaunchReceipts from "../persistence/McpLaunchReceipts.ts";
import { asAtumMcpScope } from "./mcpInvocationHelpers.ts";

/** The launch receipt principal of a native grant. It spans consent revisions. */
export const nativeLaunchPrincipal = ({ audience, clientId, binding }: ForwardGrant) =>
  `native:${JSON.stringify([audience, binding.owner, binding.agent, binding.generation, binding.mac, clientId])}`;

const PROBE_ID = /^[\x21-\x7e]{1,256}$/;

/** The relay names a launch as base64url JSON `[turnId, threadId, runId]`. The IDs prove nothing. */
export const parseOriginalProbe = (header: string | undefined) => {
  if (header === undefined || !/^[A-Za-z0-9_-]{1,1200}$/.test(header)) return undefined;
  const bytes = Buffer.from(header, "base64url");
  if (bytes.toString("base64url") !== header) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString("utf8"));
  } catch {
    return undefined;
  }
  if (
    !Array.isArray(value) ||
    value.length !== 3 ||
    !value.every((part) => typeof part === "string" && PROBE_ID.test(part))
  )
    return undefined;
  const [turnId, threadId, runId] = value as [string, string, string];
  return { launchKey: `relay:${turnId}`, threadId, runId };
};

/**
 * The fresh scoped launch that created `threadId`, or nothing. It needs the thread's own private
 * binding to carry that launch's key under exactly the caller's grant, consent revision included,
 * and the launch receipt of that key to name this thread and a run.
 */
export const scopedRelayOriginal = Effect.fn("atum.scopedRelayOriginal")(function* (
  scope: McpInvocationContext.McpInvocationScope,
  receipts: McpLaunchReceipts.McpLaunchReceipts["Service"] | undefined,
  threadId: string,
  launchKey?: string,
) {
  const caller = asAtumMcpScope(scope);
  const consent = caller?.client?.nativeConsent;
  const grantsPath = forwardGrantsFile;
  if (
    caller?.scopedRelay !== true ||
    consent?.audience !== "owner_schedule" ||
    !grantsPath ||
    receipts === undefined
  )
    return undefined;
  const saved = yield* Effect.tryPromise({
    try: () => savedThreadBinding(grantsPath, threadId),
    catch: () => new ForwardAdmissionError({ message: "Native thread binding unavailable" }),
  }).pipe(Effect.orElseSucceed(() => undefined));
  const savedKey = saved?.scopedLaunch;
  if (
    saved === undefined ||
    typeof savedKey !== "string" ||
    !savedKey.startsWith("relay:") ||
    (launchKey !== undefined && savedKey !== launchKey) ||
    consentFingerprint(saved) !== consentFingerprint(consent)
  )
    return undefined;
  const receipt = yield* receipts
    .get({
      principalScope: nativeLaunchPrincipal(consent),
      clientRequestId: savedKey,
      nowMs: yield* Clock.currentTimeMillis,
    })
    .pipe(
      Effect.map(Option.getOrUndefined),
      Effect.orElseSucceed(() => undefined),
    );
  if (receipt === undefined || receipt.threadId !== threadId || receipt.runId === null)
    return undefined;
  return {
    launchKey: savedKey,
    projectId: receipt.projectId,
    messageId: receipt.messageId,
    threadId: receipt.threadId,
    runId: receipt.runId,
  };
});

export type ScopedRelayOriginal = NonNullable<
  Effect.Success<ReturnType<typeof scopedRelayOriginal>>
>;

/** What the MCP interrupt records when its caller gives no reason. */
const SCOPED_STOP_REASON = "Stopped by an agent";

/**
 * One interrupt command per original run, whoever asks: the relay, its retry, or this server on
 * withdrawal. The command receipt then makes every later request a replay of the first.
 */
export const scopedStopCommand = (
  scope: McpInvocationContext.McpInvocationScope,
  original: Pick<ScopedRelayOriginal, "launchKey" | "threadId" | "runId">,
) => {
  const stopScope = {
    ...scope,
    requestNamespace: `scoped-relay-stop:${original.threadId}:${original.runId}`,
  };
  const requestKey = `${original.launchKey}:stop`;
  return {
    scope: stopScope,
    requestKey,
    commandId: stableCommandId({ scope: stopScope, requestKey, operation: "thread-interrupt" }),
  };
};

let watching = 0;
/** Launches still being watched for withdrawal. */
export const scopedWithdrawalWatchers = () => watching;

/**
 * Watches one acknowledged scoped launch for as long as its run is active, and interrupts exactly
 * that run once the owner withdraws the grant it started under. Nothing has to call this server
 * again for that to happen. An unreadable or ambiguous consent file is looked at again later. The
 * stop is never asked of a later run of the same thread.
 */
export const watchScopedWithdrawal = (input: {
  readonly threads: Pick<ThreadManagementServiceShape, "getThreadRecords" | "interruptThread">;
  readonly scope: McpInvocationContext.McpInvocationScope;
  readonly grantsPath: string;
  readonly grant: ForwardGrant;
  readonly original: ScopedRelayOriginal;
}): Effect.Effect<void> => {
  const { threads, original } = input;
  const { commandId } = scopedStopCommand(input.scope, original);
  const live = Effect.suspend(() =>
    threads.getThreadRecords(original.threadId, ["runs"], { runIds: [original.runId] }),
  ).pipe(
    Effect.map(({ runs }) => {
      const run = runs.find((candidate) => candidate.id === original.runId);
      return run !== undefined && !isTerminalRunStatus(run.status);
    }),
  );
  const observed = Effect.gen(function* () {
    if (!(yield* live)) return "over" as const;
    const withdrawn = yield* Effect.promise(() =>
      originalGrantWithdrawn(input.grantsPath, input.grant),
    );
    return withdrawn ? ("withdrawn" as const) : ("granted" as const);
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Scoped launch withdrawal check failed.", { cause }).pipe(
        Effect.as("granted" as const),
      ),
    ),
  );
  const stop = Effect.suspend(() =>
    threads.interruptThread({
      projectId: original.projectId,
      commandId,
      threadId: original.threadId,
      runId: original.runId,
      followRestart: false,
      reason: SCOPED_STOP_REASON,
    }),
  ).pipe(
    Effect.as(true),
    Effect.catchCause((cause) =>
      Effect.logWarning("Scoped launch stop failed.", { cause }).pipe(Effect.as(false)),
    ),
  );
  const watch = Effect.gen(function* () {
    let state = yield* observed;
    while (state === "granted") {
      yield* Effect.sleep(WITHDRAWAL_RECHECK_MS);
      state = yield* observed;
    }
    if (state === "over" || (yield* stop)) return;
    // The stop failed, so the withdrawn run may be running with no request on record. Ask once
    // more if it is still live. It is the same command: a request that was recorded is replayed.
    yield* Effect.sleep(WITHDRAWAL_RECHECK_MS);
    if (yield* live.pipe(Effect.catchCause(() => Effect.succeed(false)))) yield* stop;
  });
  return Effect.uninterruptibleMask((restore) =>
    Effect.sync(() => {
      watching += 1;
    }).pipe(
      Effect.andThen(restore(watch)),
      Effect.ensuring(
        Effect.sync(() => {
          watching -= 1;
        }),
      ),
      Effect.asVoid,
    ),
  );
};
