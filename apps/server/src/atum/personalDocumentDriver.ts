import { ProviderInstanceId, type ThreadId } from "@t3tools/contracts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import type * as Ref from "effect/Ref";
import {
  makeCapturingCodexAdapter,
  type CapturedTurn,
} from "../../testkit/CapturingCodexAdapter.ts";

export const syntheticInput = "Create one document\n";
export const syntheticDocument = "One document\n";
export const syntheticModel = "personal-document-fixture";
export const syntheticInstance = ProviderInstanceId.make("personal-document-fixture");

type Adapter = ProviderAdapter.ProviderAdapter["Service"];
type Fence = Effect.Effect<boolean>;
const armed = new WeakMap<Adapter, Map<ThreadId, Fence>>();

// A generic adapter wrapper could bless a configured user CLI. Construct the
// only eligible implementation here, without any configured driver or fallback.
export function makeSyntheticDocumentAdapter(
  captured: Ref.Ref<ReadonlyArray<CapturedTurn>>,
  holdTurn?: Effect.Effect<void>,
): Adapter {
  const base: Adapter = makeCapturingCodexAdapter(captured, {
    response: syntheticDocument,
    modelSelection: { instanceId: syntheticInstance, model: syntheticModel },
    ...(holdTurn ? { holdTurn } : {}),
  });
  const turns = new Map<ThreadId, Fence>();
  const refused = new ProviderAdapter.ProviderAdapterProtocolError({
    driver: base.driver,
    detail: "personal_document_refused",
  });
  const adapter: Adapter = {
    ...base,
    instanceId: syntheticInstance,
    openSession: Effect.fn("PersonalDocument.open")(function* (input) {
      const fence = turns.get(input.threadId);
      if (
        !fence ||
        input.initialNativeThreadId ||
        input.resumeFromSession ||
        input.modelSelection.model !== syntheticModel ||
        input.runtimePolicy.environment ||
        input.runtimePolicy.workspace ||
        !(yield* fence)
      )
        return yield* refused;
      const session = yield* base.openSession(input);
      return {
        ...session,
        instanceId: syntheticInstance,
        providerSession: { ...session.providerSession, providerInstanceId: syntheticInstance },
        ensureThread: (input) =>
          session
            .ensureThread(input)
            .pipe(Effect.map((thread) => ({ ...thread, providerInstanceId: syntheticInstance }))),
        steerTurn: () => Effect.fail(refused),
        resumeTurn: () => Effect.fail(refused),
        startTurn: Effect.fn("PersonalDocument.start")(function* (turn) {
          // One in-memory handoff. Recovery must reconcile, never replay the effect.
          if (
            turn.threadId !== input.threadId ||
            !turns.delete(turn.threadId) ||
            !turn.appThread.unattended ||
            !turn.appThread.hidden ||
            !turn.appThread.worktreePath ||
            turn.runtimePolicy.cwd !== turn.appThread.worktreePath ||
            turn.restartContinuationOfRunId ||
            turn.resume ||
            turn.nativeThreadHasTurns ||
            turn.modelSelection.model !== syntheticModel ||
            turn.appContext?.length ||
            turn.runtimePolicy.environment ||
            turn.runtimePolicy.workspace ||
            turn.message.attachments.length ||
            turn.message.text !== syntheticInput ||
            !(yield* fence)
          )
            return yield* refused;
          yield* session.startTurn(turn);
        }),
      };
    }),
  };
  Object.freeze(adapter);
  armed.set(adapter, turns);
  return adapter;
}

export const personalDocumentTurns = (adapter: Adapter) => armed.get(adapter);
