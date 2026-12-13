import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import type { VisibilityAuthority, VisibilityAuthorityTracker } from "./visibilityAuthority.ts";
import type { VisibilityClock, VisibilityClockEvent } from "./visibilityClock.ts";
import { phoneViewsEqual, type PhoneViewRevision } from "./viewRevision.ts";
import type { EligibilityFailureReason } from "./visibilityEligibility.ts";

export type PhoneGateTerminalCode =
  | "not_available"
  | "visibility_unavailable"
  | "cursor_stale"
  | "view_changed"
  | "withdrawn";

export class PhoneStreamGateError extends Schema.TaggedError<PhoneStreamGateError>()(
  "PhoneStreamGateError",
  {
    code: Schema.Literals([
      "not_available",
      "visibility_unavailable",
      "cursor_stale",
      "view_changed",
      "withdrawn",
    ]),
    message: Schema.String,
  },
) {}

export type PhoneGateCheckResult =
  | { readonly ok: true; readonly view: PhoneViewRevision }
  | { readonly ok: false; readonly reason: EligibilityFailureReason };

export interface PhoneReadGate {
  readonly check: Effect.Effect<PhoneGateCheckResult>;
  /**
   * Optional expected view (from an incoming cursor). If current view differs, fails with
   * `cursor_stale` BEFORE any hydration, snapshot, history, or replay read.
   */
  readonly expectedView?: PhoneViewRevision;
  /** Optional invalidation wake stream so quiet streams wake on visibility/scope/clock transitions. */
  readonly wakes?: Stream.Stream<PhoneInvalidationEvent>;
}

export type PhoneInvalidationEvent =
  | { readonly source: "subscribed" }
  | { readonly source: "visibility-authority"; readonly authority: VisibilityAuthority }
  | { readonly source: "visibility-clock"; readonly event: VisibilityClockEvent }
  | {
      readonly source: "desktop-scope";
      readonly reason: "changed" | "error" | "timeout";
      readonly scope?: number;
    };

export interface DesktopScopeLongPoll {
  /**
   * Wait for the next Desktop scope event after `afterScope` (e.g., `GET /phone-scope?after=<scope>`).
   * A resolved scope change, error, or timeout all trigger an invalidation event (§6.4).
   */
  readonly poll: (afterScope: number) => Effect.Effect<number, Error>;
  readonly currentScope: () => number;
  readonly pollTimeout?: Duration.Input;
}

export interface PhoneInvalidationHub {
  readonly publish: (event: PhoneInvalidationEvent) => Effect.Effect<void>;
  readonly publishUnsafe: (event: PhoneInvalidationEvent) => void;
  /**
   * Each reader gets an initial wake after registration. Re-read the view on that wake
   * and on subsequent changes. Streams and waiting reads share one Desktop poll until
   * the last reader finishes, including cancellation.
   */
  readonly subscribe: Stream.Stream<PhoneInvalidationEvent>;
  /**
   * Run a waiting read while holding the Desktop scope long-poll (if configured) and racing
   * against invalidation wakeups (§6.4).
   */
  readonly waitUntilInvalidatedOrResult: <A, E, R>(input: {
    readonly initialView: PhoneViewRevision;
    readonly check: Effect.Effect<PhoneGateCheckResult>;
    readonly wait: Effect.Effect<A, E, R>;
    readonly waitTimeout?: Duration.Input;
  }) => Effect.Effect<
    | { readonly kind: "result"; readonly value: A; readonly view: PhoneViewRevision }
    | { readonly kind: "timeout"; readonly view: PhoneViewRevision }
    | { readonly kind: "withdrawn" }
    | { readonly kind: "visibility_unavailable" }
    | { readonly kind: "view_changed"; readonly view: PhoneViewRevision },
    E,
    R
  >;
}

export const makePhoneInvalidationHub = Effect.fn("phoneVisibility.makePhoneInvalidationHub")(
  function* (
    options: {
      readonly visibilityAuthorityTracker?: VisibilityAuthorityTracker;
      readonly visibilityAuthorityChanges?: Stream.Stream<VisibilityAuthority>;
      readonly visibilityClock?: VisibilityClock;
      readonly visibilityClockChanges?: Stream.Stream<VisibilityClockEvent>;
      readonly desktopScopeLongPoll?: DesktopScopeLongPoll;
    } = {},
  ): Effect.fn.Return<PhoneInvalidationHub, never, Scope.Scope> {
    const hubScope = yield* Effect.scope;
    const pubSub = yield* PubSub.unbounded<PhoneInvalidationEvent>();
    let activeWaiters = 0;
    let scopePollFiber: Fiber.Fiber<void, never> | null = null;

    const publishUnsafe = (event: PhoneInvalidationEvent): void => {
      PubSub.publishUnsafe(pubSub, event);
    };

    const publish = (event: PhoneInvalidationEvent) =>
      PubSub.publish(pubSub, event).pipe(Effect.asVoid);

    if (options.visibilityClock !== undefined) {
      const clock = options.visibilityClock;
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          clock.subscribeListener((event) => {
            publishUnsafe({ source: "visibility-clock", event });
          }),
        ),
        (unsubscribe) => Effect.sync(unsubscribe),
      );
    } else if (options.visibilityClockChanges !== undefined) {
      yield* options.visibilityClockChanges.pipe(
        Stream.runForEach((event) => publish({ source: "visibility-clock", event })),
        Effect.forkIn(hubScope),
      );
      yield* Effect.yieldNow;
    }

    if (options.visibilityAuthorityTracker !== undefined) {
      const tracker = options.visibilityAuthorityTracker;
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          tracker.subscribeListener((authority) => {
            publishUnsafe({ source: "visibility-authority", authority });
          }),
        ),
        (unsubscribe) => Effect.sync(unsubscribe),
      );
    } else if (options.visibilityAuthorityChanges !== undefined) {
      yield* options.visibilityAuthorityChanges.pipe(
        Stream.runForEach((authority) => publish({ source: "visibility-authority", authority })),
        Effect.forkIn(hubScope),
      );
      yield* Effect.yieldNow;
    }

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
        // A quiet replay may have no first item. Recheck after registration to cover
        // changes between preparing the stream and the consumer starting it.
        return Stream.make({ source: "subscribed" } as const).pipe(
          Stream.concat(Stream.fromSubscription(subscription)),
        );
      }),
    );

    const evaluateWake = (
      initialView: PhoneViewRevision,
      check: Effect.Effect<PhoneGateCheckResult>,
    ) =>
      check.pipe(
        Effect.map((result) => {
          if (!result.ok) {
            return result.reason === "unavailable"
              ? ({ kind: "visibility_unavailable" } as const)
              : ({ kind: "withdrawn" } as const);
          }
          if (!phoneViewsEqual(initialView, result.view)) {
            return { kind: "view_changed", view: result.view } as const;
          }
          return null;
        }),
      );

    const waitUntilInvalidatedOrResult: PhoneInvalidationHub["waitUntilInvalidatedOrResult"] = (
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
                      if (!phoneViewsEqual(input.initialView, checked.view)) {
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

/**
 * Evaluate a PhoneReadGate before starting a read; fails with `PhoneStreamGateError` if refused
 * or if an expected cursor view is stale.
 */
export const evaluateGateInitial = (
  gate: PhoneReadGate,
): Effect.Effect<PhoneViewRevision, PhoneStreamGateError> =>
  gate.check.pipe(
    Effect.flatMap((result) => {
      if (!result.ok) {
        return Effect.fail(
          result.reason === "unavailable"
            ? new PhoneStreamGateError({
                code: "visibility_unavailable",
                message: "Visibility authority is unavailable.",
              })
            : new PhoneStreamGateError({
                code: "not_available",
                message: "Thread is not available.",
              }),
        );
      }
      if (gate.expectedView !== undefined && !phoneViewsEqual(gate.expectedView, result.view)) {
        return Effect.fail(
          new PhoneStreamGateError({
            code: "cursor_stale",
            message: "Cursor view revision is stale.",
          }),
        );
      }
      return Effect.succeed(result.view);
    }),
  );

/**
 * Re-evaluate a PhoneReadGate after preparing a payload and before emitting/returning it.
 */
export const evaluateGateMatch = (
  gate: PhoneReadGate,
  expectedView: PhoneViewRevision,
  phase: "prepare" | "live",
): Effect.Effect<PhoneViewRevision, PhoneStreamGateError> =>
  gate.check.pipe(
    Effect.flatMap((result) => {
      if (!result.ok) {
        return Effect.fail(
          result.reason === "unavailable"
            ? new PhoneStreamGateError({
                code: "visibility_unavailable",
                message: "Visibility authority became unavailable.",
              })
            : new PhoneStreamGateError({
                code: phase === "live" ? "withdrawn" : "not_available",
                message:
                  phase === "live"
                    ? "Thread was withdrawn from mobile visibility."
                    : "Thread is no longer available.",
              }),
        );
      }
      if (!phoneViewsEqual(expectedView, result.view)) {
        return Effect.fail(
          new PhoneStreamGateError({
            code: "view_changed",
            message: "Thread visibility view changed before delivery.",
          }),
        );
      }
      return Effect.succeed(result.view);
    }),
  );

/**
 * Gate an upstream stream before every emitted item and on every hub wake so quiet threads
 * still withdraw with one terminal `PhoneStreamGateError` and emit nothing after (§6.3, §6.4).
 */
export function gateThreadStream<Item, E, R>(
  stream: Stream.Stream<Item, E, R>,
  gate: PhoneReadGate,
  activeView: PhoneViewRevision,
): Stream.Stream<Item, E | PhoneStreamGateError, R> {
  const wakeGuard = gate.wakes?.pipe(
    Stream.mapEffect(() => evaluateGateMatch(gate, activeView, "live")),
    Stream.drain,
  );
  // Merge can read ahead. Check each item downstream of its buffer, at consumer demand.
  const live =
    wakeGuard === undefined ? stream : Stream.merge(stream, wakeGuard, { haltStrategy: "left" });
  return live.pipe(
    Stream.mapEffect((item) => evaluateGateMatch(gate, activeView, "live").pipe(Effect.as(item))),
  );
}
