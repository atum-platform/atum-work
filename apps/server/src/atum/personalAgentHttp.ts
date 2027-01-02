// oxlint-disable effecttsgo/node-builtin-import -- Dedicated Ed25519 PKCS8/SPKI key derivation and atomic 0o600/0o700 state persistence.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import { AuthOrchestrationOperateScope as OP_SCOPE } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { Clock, Context, Effect, Layer, Schema as S, Semaphore } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { EnvironmentAuth } from "../auth/EnvironmentAuth.ts";
import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { ServerConfig } from "../config.ts";
import { getActiveCompanyMode as companyMode } from "./company/companyMode.ts";
import { isDirectLoopbackRequest as isLoopback } from "./directLoopback.ts";
import { PERSONAL_AGENT_CONTROL_PATH as PATH } from "./environmentAuthWrapper.ts";
import { isWorkService as isWork, mainSubject } from "./workService.ts";
export { PATH as PERSONAL_AGENT_CONTROL_PATH };
const [SIGN, STORE] = ["personal-agent-ed25519-pkcs8", "personal-agent-matrix-store-key"] as const;
const noStore = { headers: { "cache-control": "no-store" } } as const;
const empty = (status: number) => HttpServerResponse.empty({ status, ...noStore });
const okJson = (b: Out) => HttpServerResponse.jsonUnsafe(b, noStore);
const fail = (s: 400 | 409 | 503) => Effect.fail(s);
const try0 = <A>(fn: () => A) => Effect.try({ try: fn, catch: () => 503 as const });
const { Struct: st, Literal: lit } = S;
const p = (r: RegExp) => S.String.check(S.isPattern(r));
const U = p(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu);
const [F, D] = [p(/^[A-Za-z0-9+/_-]{43}$/u), p(/^[A-Za-z0-9._-]{1,128}$/u)];
const A = st({
  executorId: U,
  baseUrl: p(/^https:\/\/[^?#\s@]{1,248}$/iu).check(S.makeFilter((v) => URL.canParse(v))),
  userId: p(/^@[A-Za-z0-9._=\-/+]{1,128}:[A-Za-z0-9.\-:[\]]{1,128}$/u),
  roomId: p(/^![A-Za-z0-9._=\-/+]{1,128}(?::[A-Za-z0-9.\-:[\]]{1,128})?$/u),
  keyId: p(/^[A-Za-z0-9_-]{43}$/u),
});
const C = st({ accessToken: p(/^(?=.*\S)[^\x00-\x1f\x7f]{1,2048}$/u), expiresAt: S.Int });
const O = S.Union([
  st({ op: lit("prepare") }),
  st({ op: lit("put"), assignment: A, ownerDevice: D, ownerFingerprint: F, credential: C }),
  st({ op: lit("confirm"), executorId: U, agentFingerprint: F }),
  st({ op: lit("remove"), executorId: U }),
  st({ op: lit("status") }),
]);
const parse = S.decodeUnknownOption(S.fromJsonString(O), { onExcessProperty: "error" });
type State = "off" | "pending_confirm" | "ready" | "error";
type Asg = typeof A.Type;
type K = "ownerDevice" | "ownerFingerprint" | "agentFingerprint" | "code";
export type PersonalAgentState = Partial<Record<K, string>> & { state: State; assignment?: Asg };
type H = Effect.Effect<void, string | { readonly _tag: string }>;
export type PersonalAgentRuntimeHooks = {
  readonly onPut?: (s: PersonalAgentState, c: typeof C.Type, k: Uint8Array) => H;
  readonly onConfirm?: (s: PersonalAgentState) => H;
  readonly onRemove?: (executorId: string) => H;
};
type Out = { servicePublicKey: string; keyId: string } | { state: State; code?: string };
const deriveKey = (pkcs8: Uint8Array) => {
  const k = NodeCrypto.createPrivateKey({ key: Buffer.from(pkcs8), format: "der", type: "pkcs8" });
  const spki = NodeCrypto.createPublicKey(k).export({ format: "der", type: "spki" });
  const keyId = NodeCrypto.createHash("sha256").update(spki).digest("base64url");
  return { servicePublicKey: spki.toString("base64"), keyId };
};
const readState = (file: string): PersonalAgentState => {
  try {
    if (!NodeFS.existsSync(file)) return { state: "off" };
    const s = JSON.parse(NodeFS.readFileSync(file, "utf8")) as PersonalAgentState;
    if (/^(off|pending_confirm|ready|error)$/.test(s?.state)) return s;
  } catch {}
  return { state: "error", code: "invalid_state" };
};
const writeState = (dir: string, file: string, next: PersonalAgentState) => {
  NodeFS.mkdirSync(dir, { recursive: true, mode: 0o700 });
  NodeFS.chmodSync(dir, 0o700);
  const tmp = `${file}.${NodeCrypto.randomUUID()}.tmp`;
  try {
    NodeFS.writeFileSync(tmp, JSON.stringify(next), { flag: "wx", mode: 0o600, flush: true });
    NodeFS.renameSync(tmp, file);
  } finally {
    NodeFS.rmSync(tmp, { force: true });
  }
};
const toErr = (x: unknown): 400 | 409 | 503 => (x === 400 || x === 409 ? x : 503);
const statusOf = ({ state, code }: PersonalAgentState) => (code ? { state, code } : { state });
const mk = Effect.fn("PersonalAgentRuntime.make")(function* (hooks?: PersonalAgentRuntimeHooks) {
  const secrets = yield* ServerSecretStore;
  const { stateDir } = yield* ServerConfig;
  const file = `${stateDir}/personal-agent-state.json`;
  const gate = yield* Semaphore.make(1);
  let _cred: typeof C.Type | undefined;
  const loadKey = Effect.flatMap(secrets.get(SIGN), (r) =>
    r._tag === "Some" ? try0(() => deriveKey(r.value)) : Effect.undefined,
  );
  const execute = Effect.fn("PersonalAgentRuntime.execute")(
    function* (op: typeof O.Type) {
      if (op.op === "status") return statusOf(readState(file));
      if (op.op === "prepare") {
        const cur = yield* loadKey;
        if (cur) return cur;
        const k = NodeCrypto.generateKeyPairSync("ed25519").privateKey;
        yield* Effect.ignore(secrets.create(SIGN, k.export({ format: "der", type: "pkcs8" })));
        return (yield* loadKey) ?? (yield* fail(503));
      }
      if (op.op === "put") {
        if (op.credential.expiresAt <= (yield* Clock.currentTimeMillis)) return yield* fail(400);
        const key = yield* loadKey;
        if (!key || key.keyId !== op.assignment.keyId) return yield* fail(409);
        const storeKey = yield* secrets.getOrCreateRandom(STORE, 32);
        const { op: _, credential, ...pin } = op;
        const next: PersonalAgentState = { state: "pending_confirm", ...pin };
        yield* try0(() => writeState(stateDir, file, next));
        _cred = credential;
        if (hooks?.onPut) yield* hooks.onPut(next, credential, storeKey);
        return { state: "pending_confirm" as const };
      }
      if (op.op === "confirm") {
        const cur = readState(file);
        const { state: s0, assignment: a0, ownerFingerprint: fp } = cur;
        const ok = /^(pending_confirm|ready)$/.test(s0) && a0?.executorId === op.executorId;
        if (!ok || !fp || op.agentFingerprint === fp) return yield* fail(409);
        const next = { ...cur, state: "ready" as const, agentFingerprint: op.agentFingerprint };
        yield* try0(() => writeState(stateDir, file, next));
        if (hooks?.onConfirm) yield* hooks.onConfirm(next);
        return { state: "ready" as const };
      }
      const pinned = readState(file).assignment?.executorId;
      if (pinned !== undefined && pinned !== op.executorId) return yield* fail(409);
      if (hooks?.onRemove) yield* hooks.onRemove(op.executorId);
      _cred = undefined;
      yield* try0(() => NodeFS.rmSync(file, { force: true }));
      yield* Effect.all([secrets.remove(SIGN), secrets.remove(STORE)]);
      return { state: "off" as const };
    },
    (e) => gate.withPermits(1)(Effect.mapError(e, toErr)),
  );
  return PersonalAgentRuntime.of({ execute });
});
export class PersonalAgentRuntime extends Context.Service<
  PersonalAgentRuntime,
  { readonly execute: (op: typeof O.Type) => Effect.Effect<Out, 400 | 409 | 503> }
>()("t3/atum/personalAgentHttp/PersonalAgentRuntime") {
  static readonly layer = Layer.effect(this, mk());
  static readonly layerWithHooks = (h: PersonalAgentRuntimeHooks) => Layer.effect(this, mk(h));
}
const route = Effect.gen(function* () {
  const auth = yield* EnvironmentAuth;
  const { baseDir: dir } = yield* ServerConfig;
  const env = yield* HostProcess.Environment;
  const rt = yield* PersonalAgentRuntime;
  const cm = yield* companyMode;
  const handle = Effect.gen(function* () {
    const req = yield* HttpServerRequest.HttpServerRequest;
    const s = yield* auth.authenticateHttpRequest(req).pipe(Effect.option);
    if (s._tag === "None") return empty(401);
    const work = yield* try0(() => isWork(dir, env)).pipe(Effect.orElseSucceed(() => false));
    const { method: m, subject: sub, scopes: sc } = s.value;
    if (!work || (cm ?? (yield* companyMode)) !== null || !isLoopback(req)) return empty(403);
    if (req.url.includes("?") || m !== "bearer-access-token") return empty(403);
    if (sub !== mainSubject(dir) || sc.length !== 1 || sc[0] !== OP_SCOPE) return empty(403);
    const { "content-length": cl = "", "content-type": ct = "" } = req.headers;
    if (!/^[1-9]\d*$/u.test(cl) || !/^application\/json(?:\s*;|$)/iu.test(ct)) return empty(400);
    if (Number(cl) > 4096) return empty(413);
    const raw = yield* req.text.pipe(Effect.option);
    if (raw._tag === "None" || Buffer.byteLength(raw.value) < 1) return empty(400);
    if (Buffer.byteLength(raw.value) > 4096) return empty(413);
    const op = parse(raw.value);
    if (op._tag === "None") return empty(400);
    return yield* Effect.match(rt.execute(op.value), { onFailure: empty, onSuccess: okJson });
  }).pipe(Effect.orElseSucceed(() => empty(503)));
  return HttpRouter.add("POST", PATH, handle);
});
export const layerPersonalAgentRoute = Layer.unwrap(route);
