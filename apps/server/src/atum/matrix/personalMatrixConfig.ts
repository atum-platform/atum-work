// oxlint-disable effecttsgo/node-builtin-import -- Key lstat checks and home path resolution.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
// oxlint-enable effecttsgo/node-builtin-import
import { NonNegativeInt, ProviderInstanceId, TrimmedNonEmptyString as S } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export const PERSONAL_MATRIX_CONFIG_FILENAME = "personal-matrix.json";
const Opt = Schema.optional;
const AgentSchema = Schema.Struct({
  agentId: S,
  executorId: S,
  ownerUserId: S,
  agentUserId: S,
  deviceId: S,
  roomId: S,
  audienceRevision: Schema.Union([S, NonNegativeInt]),
  matrixSession: Schema.Union([S, Schema.Record(Schema.String, Schema.Unknown)]),
  agentFingerprint: S,
  storeDir: S,
  keyPath: S,
  modelSelection: Schema.Struct({ instanceId: ProviderInstanceId, model: S, effort: Opt(S) }),
  sessionEndpoint: Opt(S),
  accessTokenFile: Opt(S),
});
export const PersonalMatrixConfig = Schema.Struct({
  enabled: Schema.Boolean,
  bridgeModulePath: Opt(Schema.String),
  baseUrl: S,
  workspaceDir: S,
  agents: Schema.Array(AgentSchema),
});
export type PersonalMatrixConfig = typeof PersonalMatrixConfig.Type;
export type PersonalMatrixAgentConfig = typeof AgentSchema.Type;
export type PersonalMatrixConfigError = Error & { readonly code: string };
type Env = Readonly<Record<string, string | undefined>>;
const fail = (code: string, m: unknown): PersonalMatrixConfigError =>
  Object.assign(new Error(`Personal Matrix (${code}): ${String(m)}`), { code });
export const expandHomeDir = (p: string) =>
  NodePath.resolve(p.replace(/^~(?=$|\/)/, NodeOS.homedir()));
const decode = Schema.decodeUnknownSync(Schema.fromJsonString(PersonalMatrixConfig));

export const loadPersonalMatrixConfig = ({ stateDir, env }: { stateDir: string; env: Env }) =>
  Effect.try({
    try: () => {
      const p = env.ATUM_PERSONAL_MATRIX_CONFIG?.trim();
      const file = expandHomeDir(p || NodePath.join(stateDir, PERSONAL_MATRIX_CONFIG_FILENAME));
      if (!NodeFS.existsSync(file)) return Option.none<PersonalMatrixConfig>();
      const cfg = decode(NodeFS.readFileSync(file, "utf8"));
      if (!cfg.enabled) return Option.none<PersonalMatrixConfig>();
      for (const a of cfg.agents) {
        const fps = a.accessTokenFile ? [a.keyPath, a.accessTokenFile] : [a.keyPath];
        for (const fp of fps) {
          const sp = expandHomeDir(fp);
          const st = NodeFS.lstatSync(sp);
          if (st.isSymbolicLink()) throw fail("secret_file_symlink", sp);
          if (!st.isFile()) throw fail("secret_file_not_regular", sp);
          if (st.mode & 0o077) throw fail("secret_file_too_permissive", sp);
        }
      }
      // The bridge must open exactly the paths checked above.
      const agents = cfg.agents.map((a) => ({
        ...a,
        storeDir: expandHomeDir(a.storeDir),
        keyPath: expandHomeDir(a.keyPath),
        ...(a.accessTokenFile ? { accessTokenFile: expandHomeDir(a.accessTokenFile) } : {}),
      }));
      return Option.some({ ...cfg, agents });
    },
    catch: (e) =>
      e instanceof Error && "code" in e && !("syscall" in e)
        ? (e as PersonalMatrixConfigError)
        : fail("config_invalid", e),
  });
