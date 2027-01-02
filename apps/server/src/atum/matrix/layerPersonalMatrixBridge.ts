// oxlint-disable effecttsgo/node-builtin-import -- Dynamic bridge import and workspaceDir setup.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSea from "node:sea";
import * as NodeURL from "node:url";
// oxlint-enable effecttsgo/node-builtin-import
import { CommandId, ProjectId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as ServerConfig from "../../config.ts";
import * as ThreadLaunch from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadMgmt from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as ServerActivation from "../../serverActivation.ts";
import * as Startup from "../../serverRuntimeStartup.ts";
import * as CompanyMode from "../company/companyMode.ts";
import {
  expandHomeDir,
  loadPersonalMatrixConfig,
  type PersonalMatrixAgentConfig,
} from "./personalMatrixConfig.ts";
import * as Runner from "./personalMatrixRunner.ts";

type Bridge = Runner.MatrixBridgePort;
async function openBridge(p: string, opts: Record<string, unknown>): Promise<Bridge> {
  const url = p.startsWith("file:") ? p : NodeURL.pathToFileURL(expandHomeDir(p)).href;
  const m = (await import(url)) as Record<string, unknown>;
  const fn = m.createBridge ?? m.openBridge ?? m.default;
  if (typeof fn === "function") return fn(opts);
  const B = m.Bridge as { new (o: unknown): Bridge; create?: (o: unknown) => Promise<Bridge> };
  return B?.create ? B.create(opts) : new B(opts);
}

const backoff = Schedule.exponential("5 seconds").pipe(
  Schedule.modifyDelay(({ duration }) =>
    Effect.succeed(Duration.min(duration, Duration.minutes(5))),
  ),
);
/** Each agent owns its ledger: runners keep it in memory and would overwrite each other's. */
const agentStateDir = (stateDir: string, a: PersonalMatrixAgentConfig) =>
  NodePath.join(
    stateDir,
    "personal-matrix",
    NodeCrypto.createHash("sha256")
      .update(JSON.stringify([a.agentId, a.agentUserId, a.roomId]))
      .digest("hex")
      .slice(0, 32),
  );
const warn = (msg: string) => (cause: unknown) => Effect.logWarning(msg, { cause });

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const env = yield* HostProcess.Environment;
    const onErr = (e: { message: string }) =>
      Effect.logWarning(e.message).pipe(Effect.as(Option.none()));
    const loaded = yield* loadPersonalMatrixConfig({ stateDir, env }).pipe(Effect.catch(onErr));
    if (Option.isNone(loaded)) return;
    const cfg = loaded.value;
    if ((yield* CompanyMode.CompanyMode).isCompanyMode) {
      yield* Effect.logWarning("Personal Matrix is off in company mode");
      return;
    }
    const isSea = NodeSea.isSea();
    const packagedBridge = NodePath.join(
      NodePath.dirname(process.execPath),
      "matrix-bridge",
      "bridge.mjs",
    );
    const bridgePath =
      cfg.bridgeModulePath?.trim() ||
      (isSea && NodeFS.existsSync(packagedBridge) ? packagedBridge : "");
    if (!bridgePath) {
      yield* Effect.logWarning("Personal Matrix (config_invalid): missing bridgeModulePath");
      return;
    }
    const startup = yield* Startup.ServerRuntimeStartup;
    const providers = yield* ProviderRegistry.ProviderRegistry;
    const projects = yield* ProjectService.ProjectService;
    const launcher = yield* ThreadLaunch.ThreadLaunchService;
    const threads = yield* ThreadMgmt.ThreadManagementService;
    const random = yield* SecureRandom.SecureRandom;
    const resolveProjectId = Effect.fn("PersonalMatrixBridge.resolveProjectId")(function* (
      dir: string,
    ) {
      const root = expandHomeDir(dir);
      NodeFS.mkdirSync(root, { recursive: true });
      const id = ProjectId.make(yield* random.uuidV4());
      const title = NodePath.basename(root) || "Atum Drive";
      const req = {
        commandId: CommandId.make(`pmx:${id}`),
        projectId: id,
        title,
        workspaceRoot: root,
      };
      return (yield* projects
        .bootstrap(req)
        .pipe(Effect.mapError((cause) => new Runner.PersonalMatrixBridgeError({ cause })))).project
        .id;
    });
    const runtime = {
      ...threads,
      getProviders: providers.getProviders,
      launch: launcher.launch,
      resolveProjectId,
    };
    const boot = Effect.gen(function* () {
      yield* startup.awaitCommandReady;
      for (const agent of cfg.agents) {
        const job = Effect.gen(function* () {
          let opened: Bridge | undefined;
          // Registered before the signal, so turns are aborted before their bridge closes.
          yield* Effect.addFinalizer(() =>
            Effect.ignore(
              Effect.tryPromise({
                try: () => Promise.resolve(opened?.stop()),
                catch: (cause) => new Runner.PersonalMatrixBridgeError({ cause }),
              }),
            ),
          );
          const signal = yield* Effect.abortSignal;
          const opts = {
            ...agent,
            baseUrl: cfg.baseUrl,
            ...(isSea ? { engineProcess: { execPath: process.execPath } } : {}),
            signal,
          };
          const bridge = yield* Effect.tryPromise({
            try: () => openBridge(bridgePath, opts),
            catch: (cause) => new Runner.PersonalMatrixBridgeError({ cause }),
          });
          opened = bridge;
          const runner = yield* Runner.makePersonalMatrixRunner({
            stateDir: agentStateDir(stateDir, agent),
            workspaceDir: cfg.workspaceDir,
            agent,
            bridge,
            runtime,
          });
          // `watch` may return once it is subscribed; this loop keeps the bridge open after that.
          const retry = Effect.sleep("30 seconds").pipe(
            Effect.andThen(runner.retryUndelivered()),
            Effect.forever,
          );
          yield* Effect.all([runner.start(signal), retry], { concurrency: "unbounded" });
        }).pipe(
          Effect.scoped,
          Effect.tapError(warn(agent.agentId)),
          // oxlint-disable-next-line t3code/no-unbounded-retry -- background supervisor: the service can start before the network; capped backoff runs until the server stops
          Effect.retry(backoff),
          Effect.catchDefect(warn(agent.agentId)),
        );
        yield* Effect.forkScoped(job);
      }
    }).pipe(Effect.catchCause(warn("Personal Matrix startup failed")));
    yield* ServerActivation.forkParked(boot);
  }),
);
