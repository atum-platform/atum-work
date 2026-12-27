import { AuthSessionId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as AssetSigner from "../../assets/AssetSigner.ts";
import * as PayloadSigner from "../../auth/PayloadSigner.ts";
import { CurrentDesktopPeerSession, fenceCurrentResponse } from "./gate.ts";
import { DesktopPeerSessionManager } from "./sessionStoreWrapper.ts";

const SESSION_SEPARATOR = "~";

/** Compared as text by the server that signed it; it opens nothing. */
const DOCUMENT_PROOF_PREFIX = "mcp-app-document:";

const peerPayload = (sessionId: string, payload: string) => `desktop-peer:${sessionId}:${payload}`;

/**
 * Signed asset and upload URLs carry no session, so one a peer obtained would keep working after its
 * access ended. A URL signed for a peer names its session, which is checked on every use.
 */
export const layer = Layer.effect(
  AssetSigner.AssetSigner,
  Effect.gen(function* () {
    const signer = yield* PayloadSigner.make("asset-access-signing-key");
    const desktopPeerSessions = yield* DesktopPeerSessionManager;
    return AssetSigner.AssetSigner.of({
      sign: Effect.fnUntraced(function* (payload) {
        const sessionId = yield* CurrentDesktopPeerSession;
        if (sessionId === undefined || payload.startsWith(DOCUMENT_PROOF_PREFIX)) {
          return yield* signer.sign(payload);
        }
        const signature = yield* signer.sign(peerPayload(sessionId, payload));
        return `${signature}${SESSION_SEPARATOR}${sessionId}`;
      }),
      verify: Effect.fnUntraced(function* (payload, signature) {
        const split = signature.indexOf(SESSION_SEPARATOR);
        if (split < 0) return yield* signer.verify(payload, signature);
        const sessionId = AuthSessionId.make(signature.slice(split + 1));
        if (!(yield* signer.verify(peerPayload(sessionId, payload), signature.slice(0, split)))) {
          return false;
        }
        const ask = (action: Parameters<typeof desktopPeerSessions.admitDesktopPeer>[1]) =>
          desktopPeerSessions.admitDesktopPeer({ sessionId }, action);
        if ((yield* ask("http")).status !== "current") return false;
        yield* fenceCurrentResponse(ask);
        return true;
      }),
    });
  }),
);
