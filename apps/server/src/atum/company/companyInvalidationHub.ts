// oxlint-disable-next-line effecttsgo/node-builtin-import -- Synchronous SHA-256 digest over canonical visibility rows.
import * as NodeCrypto from "node:crypto";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as PubSub from "effect/PubSub";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { companyViewsEqual, type CompanyWorkViewRevision } from "./companyProtocol.ts";

export interface DesktopScopeLongPoll {
  /**
   * Wait for the next Desktop scope event after `afterScope` (e.g., `GET /company-scope?after=<scope>`).
   * A resolved scope change, error, or timeout all trigger an invalidation event.
   */
  readonly poll: (afterScope: number) => Effect.Effect<number, Error>;
  readonly currentScope: () => number;
  readonly pollTimeout?: Duration.Input;
}

export type CompanyInvalidationEvent =
  | { readonly source: "subscribed" }
  | {
      readonly source: "desktop-scope";
      readonly reason: "changed" | "error" | "timeout";
      readonly scope?: number;
    };

export type CompanyGateCheckResult =
  | { readonly ok: true; readonly view: CompanyWorkViewRevision }
  | { readonly ok: false; readonly reason: "unavailable" | "not-eligible" };

export interface CompanyInvalidationHub {
  readonly publish: (event: CompanyInvalidationEvent) => Effect.Effect<void>;
  readonly publishUnsafe: (event: CompanyInvalidationEvent) => void;
  /**
   * Each reader gets an initial wake after registration. Streams and waiting reads share one
   * Desktop scope poll until the last reader finishes, including cancellation.
   */
  readonly subscribe: Stream.Stream<CompanyInvalidationEvent>;
  /**
   * Run a waiting read while holding the Desktop scope long-poll (if configured) and racing
   * against invalidation wakeups.
   */
  readonly waitUntilInvalidatedOrResult: <A, E, R>(input: {
    readonly initialView: CompanyWorkViewRevision;
    readonly check: Effect.Effect<CompanyGateCheckResult>;
    readonly wait: Effect.Effect<A, E, R>;
    readonly waitTimeout?: Duration.Input;
  }) => Effect.Effect<
    | { readonly kind: "result"; readonly value: A; readonly view: CompanyWorkViewRevision }
    | { readonly kind: "timeout"; readonly view: CompanyWorkViewRevision }
    | { readonly kind: "withdrawn" }
    | { readonly kind: "visibility_unavailable" }
    | { readonly kind: "view_changed"; readonly view: CompanyWorkViewRevision },
    E,
    R
  >;
}

export const makeCompanyInvalidationHub = Effect.fn("companyDoor.makeCompanyInvalidationHub")(
  function* (
    options: {
      readonly desktopScopeLongPoll?: DesktopScopeLongPoll;
    } = {},
  ): Effect.fn.Return<CompanyInvalidationHub, never, Scope.Scope> {
    const hubScope = yield* Effect.scope;
    const pubSub = yield* PubSub.unbounded<CompanyInvalidationEvent>();
    let activeWaiters = 0;
    let scopePollFiber: Fiber.Fiber<void, never> | null = null;

    const publishUnsafe = (event: CompanyInvalidationEvent): void => {
      PubSub.publishUnsafe(pubSub, event);
    };

    const publish = (event: CompanyInvalidationEvent) =>
      PubSub.publish(pubSub, event).pipe(Effect.asVoid);

    const ensureScopePollRunning = Effect.gen(function* () {
      const longPoll = options.desktopScopeLongPoll;
      if (longPoll === undefined) return;
      activeWaiters += 1;
      if (scopePollFiber !== null) return;
      const pollTimeout = longPoll.pollTimeout ?? Duration.seconds(25);
      scopePollFiber = yield* Effect.forever(
        Effect.gen(function* () {
          const after = longPoll.currentScope();
          const outcome = yield* longPoll.poll(after).pipe(
            Effect.timeoutOption(pollTimeout),
            Effect.match({
              onFailure: () => ({ source: "desktop-scope" as const, reason: "error" as const }),
              onSuccess: (maybeScope) =>
                maybeScope._tag === "None"
                  ? { source: "desktop-scope" as const, reason: "timeout" as const }
                  : {
                      source: "desktop-scope" as const,
                      reason: "changed" as const,
                      scope: maybeScope.value,
                    },
            }),
          );
          yield* publish(outcome);
          if (outcome.reason === "error") yield* Effect.sleep("1 second");
        }),
      ).pipe(Effect.forkIn(hubScope));
    });

    const releaseScopePoll = Effect.gen(function* () {
      if (options.desktopScopeLongPoll === undefined) return;
      activeWaiters = Math.max(0, activeWaiters - 1);
      if (activeWaiters === 0 && scopePollFiber !== null) {
        const fiber = scopePollFiber;
        scopePollFiber = null;
        yield* Fiber.interrupt(fiber);
      }
    });

    const subscribe = Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(pubSub);
        yield* Effect.acquireRelease(ensureScopePollRunning, () => releaseScopePoll);
        return Stream.make({ source: "subscribed" } as const).pipe(
          Stream.concat(Stream.fromSubscription(subscription)),
        );
      }),
    );

    const evaluateWake = (
      initialView: CompanyWorkViewRevision,
      check: Effect.Effect<CompanyGateCheckResult>,
    ) =>
      check.pipe(
        Effect.map((result) => {
          if (!result.ok) {
            return result.reason === "unavailable"
              ? ({ kind: "visibility_unavailable" } as const)
              : ({ kind: "withdrawn" } as const);
          }
          if (!companyViewsEqual(initialView, result.view)) {
            return { kind: "view_changed", view: result.view } as const;
          }
          return null;
        }),
      );

    const waitUntilInvalidatedOrResult: CompanyInvalidationHub["waitUntilInvalidatedOrResult"] = (
      input,
    ) =>
      Effect.acquireUseRelease(
        ensureScopePollRunning,
        () =>
          Effect.scoped(
            Effect.gen(function* () {
              // Subscribe BEFORE checking so no invalidation is missed between check and wait.
              const subscription = yield* PubSub.subscribe(pubSub);

              const immediate = yield* evaluateWake(input.initialView, input.check);
              if (immediate !== null) return immediate;

              const waitForInvalidation = Stream.fromSubscription(subscription).pipe(
                Stream.mapEffect(() => evaluateWake(input.initialView, input.check)),
                Stream.filter(
                  (outcome): outcome is NonNullable<typeof outcome> => outcome !== null,
                ),
                Stream.runHead,
                Effect.map((maybeOutcome) =>
                  maybeOutcome._tag === "Some"
                    ? maybeOutcome.value
                    : ({ kind: "withdrawn" } as const),
                ),
              );

              const waitForData = (
                input.waitTimeout === undefined
                  ? input.wait.pipe(Effect.map((value) => ({ _tag: "Data" as const, value })))
                  : input.wait.pipe(
                      Effect.timeoutOption(input.waitTimeout),
                      Effect.map((opt) =>
                        opt._tag === "Some"
                          ? { _tag: "Data" as const, value: opt.value }
                          : { _tag: "Timeout" as const },
                      ),
                    )
              ).pipe(
                Effect.flatMap((dataOutcome) =>
                  input.check.pipe(
                    Effect.map((checked) => {
                      if (!checked.ok) {
                        return checked.reason === "unavailable"
                          ? ({ kind: "visibility_unavailable" } as const)
                          : ({ kind: "withdrawn" } as const);
                      }
                      if (!companyViewsEqual(input.initialView, checked.view)) {
                        return { kind: "view_changed", view: checked.view } as const;
                      }
                      return dataOutcome._tag === "Data"
                        ? ({
                            kind: "result",
                            value: dataOutcome.value,
                            view: checked.view,
                          } as const)
                        : ({ kind: "timeout", view: checked.view } as const);
                    }),
                  ),
                ),
              );

              return yield* Effect.raceFirst(waitForInvalidation, waitForData);
            }),
          ),
        () => releaseScopePoll,
      );

    return {
      publish,
      publishUnsafe,
      subscribe,
      waitUntilInvalidatedOrResult,
    };
  },
);

export interface CanonicalCompanyVisibilityRowInput {
  readonly threadId: string;
  readonly projectId: string;
  readonly archivedAt: string | null;
  readonly deletedAt: string | null;
  readonly hidden: boolean;
  readonly sideChat: boolean;
  readonly workflowStep: boolean;
  readonly cloudBrowserRelay: boolean;
  readonly guestSharePresent: boolean;
  readonly parentThreadId: string | null;
  readonly relationshipToParent: string | null;
  readonly delegatedFromThreadId: string | null;
  readonly forkedFromThreadId: string | null;
  readonly forkedFromType: string | null;
  readonly forkedFromRunId: string | null;
  readonly tags: ReadonlyArray<string>;
}

/**
 * Deterministic SHA-256 hex digest over sorted canonical company visibility rows.
 */
export function computeCompanyVisibilityRowsHash(
  rows: ReadonlyArray<CanonicalCompanyVisibilityRowInput>,
): string {
  const sorted = [...rows].toSorted((a, b) => a.threadId.localeCompare(b.threadId));
  const canonical = sorted.map((row) => ({
    archivedAt: row.archivedAt,
    cloudBrowserRelay: row.cloudBrowserRelay,
    delegatedFromThreadId: row.delegatedFromThreadId,
    deletedAt: row.deletedAt,
    forkedFromRunId: row.forkedFromRunId,
    forkedFromThreadId: row.forkedFromThreadId,
    forkedFromType: row.forkedFromType,
    guestSharePresent: row.guestSharePresent,
    hidden: row.hidden,
    parentThreadId: row.parentThreadId,
    projectId: row.projectId,
    relationshipToParent: row.relationshipToParent,
    sideChat: row.sideChat,
    tags: row.tags,
    threadId: row.threadId,
    workflowStep: row.workflowStep,
  }));
  return NodeCrypto.createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}
