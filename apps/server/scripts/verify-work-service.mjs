// Disposable host proof. The default uses the actual launcher with a source CLI shim, never launchctl.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeSqlite from "node:sqlite";
import * as NodeEvents from "node:events";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { Socket } from "effect/socket";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { WsRpcGroup, ORCHESTRATION_PROTOCOL_VERSION } from "@t3tools/contracts";
import {
  mainSubject,
  workServiceLabel,
  runtimeDigest,
  stageWorkRuntime,
  assertWorkHome,
} from "../src/atum/workService.ts";
import { isServerOwnershipHeld } from "../src/serverOwnership.ts";
import manifest from "../package.json" with { type: "json" };

const mode = process.argv[2];
const directBundle = mode === "--packaged";
const singleArchive = mode === "--disposable-archive";
NodeAssert.ok(
  process.argv.length === 2 || (process.argv.length === 3 && (directBundle || singleArchive)),
  "Unknown or conflicting proof mode",
);
if (singleArchive) {
  NodeAssert.ok(
    process.env.GITHUB_ACTIONS === "true" &&
      process.env.ATUM_PROOF_HOST === "github-hosted" &&
      !Object.keys(process.env).some(
        (key) => key === "ATUM_PROOF_LAUNCHD" || key.startsWith("ATUM_PROOF_V2_"),
      ),
    "Single-archive launchd proof requires the disposable hosted archive job",
  );
}
const launchd =
  singleArchive || (!directBundle && process.env.ATUM_PROOF_LAUNCHD === "disposable-mac");
const bundled = launchd || directBundle;
const home = NodeFS.realpathSync(
  NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "atum-work-proof-")),
);
const join = (...parts) => NodePath.join(home, ...parts);
const base = join(
  "Library/Application Support/Atum/WorkServices",
  NodeCrypto.randomUUID().replaceAll("-", "").repeat(2),
);
const label = workServiceLabel(base);
const unit = join("Library/LaunchAgents", label + ".plist");
const domain = "gui/" + process.getuid();
const target = domain + "/" + label;
const data = NodePath.join(base, "userdata");
const state = NodePath.join(base, "runtime/service-state.json");
const runtime = NodePath.join(data, "server-runtime.json");
const serverLog = launchd ? NodePath.join(data, "logs/boot-service.log") : join("source.log");
const env = {
  HOME: home,
  PATH: "/usr/bin:/bin",
  SHELL: "/bin/sh",
  TMPDIR: home,
  XDG_CACHE_HOME: home,
  T3CODE_HOME: base,
  NODE_COMPILE_CACHE: join("cache"),
  T3CODE_HOST: "127.0.0.1",
  T3CODE_LAN: "false",
  T3CODE_TELEMETRY_ENABLED: "false",
  OTEL_SDK_DISABLED: "true",
  NO_COLOR: "1",
};
const opts = {
  cwd: home,
  env,
  encoding: "utf8",
  timeout: 120000,
  stdio: ["ignore", "pipe", "pipe"],
};
const read = (file) => JSON.parse(NodeFS.readFileSync(file, "utf8"));
const sleepUntil = async (name, check) => {
  const until = Date.now() + 120000;
  do {
    const value = await check();
    if (value) return value;
    await NodeTimersPromises.setTimeout(100);
  } while (Date.now() < until);
  throw new Error("timeout: " + name);
};
const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'";
const hook = NodePath.resolve(import.meta.dirname, "../../../scripts/atum-work/service-source.mjs");
const src = NodePath.resolve(import.meta.dirname, "../src/bin.ts");
let child,
  exit,
  cli,
  version,
  installed = false;
const run = (...args) => {
  try {
    return NodeChildProcess.execFileSync(cli, args, opts);
  } catch (error) {
    // Only fixed verbs and exit codes. CLI arguments and output may contain tickets.
    const op =
      args[0] === "__work-stage"
        ? "stage"
        : args[0] === "service" && ["install", "status", "restart", "uninstall"].includes(args[1])
          ? args[1]
          : "other";
    console.error(
      "Fixture CLI",
      op,
      "exit",
      Number.isInteger(error.status) ? error.status : "unknown",
    );
    throw error;
  }
};
const auth = (...args) => JSON.parse(run("auth", ...args, "--json", "--base-dir", base));
const sites = (error) =>
  error.stack
    ?.match(/verify-work-service\.mjs:\d+:\d+/g)
    ?.slice(0, 3)
    .join(" ") ?? "unknown";
const assertUnloaded = () => {
  // A missing GUI domain, command failure or timeout is not proof of uninstall.
  NodeChildProcess.execFileSync("/bin/launchctl", ["print", domain], { ...opts, stdio: "ignore" });
  const result = NodeChildProcess.spawnSync("/bin/launchctl", ["print", target], opts);
  NodeAssert.equal(result.status, 113, "Expected launchd service not found");
};
const stop = async () => {
  if (child) {
    child.kill("SIGTERM");
    await exit;
    child = undefined;
  }
  if (installed) {
    run("service", "uninstall", "--base-dir", base);
    NodeAssert.ok(!NodeFS.existsSync(unit));
    assertUnloaded();
    installed = false;
  }
  NodeAssert.ok(!isServerOwnershipHeld(runtime));
};
const start = () => {
  if (launchd) {
    installed = true;
    run("service", "install", "--base-dir", base);
    const plist = NodeFS.readFileSync(unit, "utf8");
    NodeAssert.ok(
      plist.includes("<string>" + label + "</string>") &&
        plist.includes(label + ".plist") &&
        plist.includes("<string>" + NodePath.join(base, "runtime/launcher/t3") + "</string>") &&
        plist.includes("<string>" + home + "</string>") &&
        plist.includes("<key>KeepAlive</key>\n  <true/>") &&
        !plist.includes("com.t3tools"),
    );
    NodeChildProcess.execFileSync("/bin/launchctl", ["print", target], opts);
    return;
  }
  const log = NodeFS.openSync(serverLog, "a", 0o600);
  child = NodeChildProcess.spawn(cli, ["__service-launcher"], {
    cwd: home,
    env: { ...env, T3_BOOT_SERVICE_UNIT: label + ".plist" },
    stdio: ["ignore", log, log],
  });
  exit = NodeEvents.once(child, "exit");
  NodeFS.closeSync(log);
};
const ready = (previous) =>
  sleepUntil("ownership", async () => {
    if (child?.exitCode != null) throw new Error("launcher exited");
    if (!NodeFS.existsSync(runtime) || !isServerOwnershipHeld(runtime)) return;
    const info = read(runtime);
    if (!info.ownerId || info.ownerId === previous?.ownerId) return;
    NodeAssert.equal(info.serverVersion, version);
    NodeAssert.equal(info.serviceManaged, true);
    NodeAssert.ok(Number.isInteger(info.port) && info.port > 0 && info.port <= 65535);
    NodeAssert.equal(info.origin, "http://127.0.0.1:" + info.port);
    const responding = await request(info, "invalid", "/api/auth/sessions").catch(() => undefined);
    if (responding?.status === 401) return info;
  });
const request = (info, token, route, extra = {}) =>
  fetch(info.origin + route, {
    redirect: "error",
    signal: AbortSignal.timeout(10000),
    headers: { authorization: "Bearer " + token, ...extra },
  });
const exchange = (info, credential) =>
  fetch(info.origin + "/oauth/token", {
    method: "POST",
    redirect: "error",
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      subject_token: credential,
      subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap",
      requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
    }),
  });
async function pair(info) {
  const { credential } = auth("pairing", "create", "--ttl", "2m");
  const response = await exchange(info, credential);
  NodeAssert.equal(response.status, 200);
  NodeAssert.ok(!(await exchange(info, credential)).ok);
  const { access_token } = await response.json();
  NodeAssert.ok(access_token);
  return access_token;
}
async function rpc(info, token, task) {
  const ticket = await fetch(info.origin + "/api/auth/websocket-ticket", {
    method: "POST",
    redirect: "error",
    headers: { authorization: "Bearer " + token },
  });
  NodeAssert.equal(ticket.status, 200);
  const url =
    info.origin.replace("http:", "ws:") +
    "/ws?orchestrationProtocol=" +
    ORCHESTRATION_PROTOCOL_VERSION +
    "&wsTicket=" +
    encodeURIComponent((await ticket.json()).ticket);
  const layer = RpcClient.layerProtocolSocket().pipe(
    Layer.provide(
      Socket.layerWebSocket(url).pipe(Layer.provide(Socket.layerWebSocketConstructorGlobal)),
    ),
    Layer.provide(RpcSerialization.layerJson),
  );
  return Effect.runPromise(
    Effect.gen(function* () {
      const client = yield* RpcClient.make(WsRpcGroup);
      return yield* task(client);
    }).pipe(Effect.provide(layer), Effect.scoped, Effect.timeout("45 seconds")),
  );
}
const threadId = NodeCrypto.randomUUID();
async function prove(info) {
  const issue = (subject) =>
    auth(
      "session",
      "issue",
      "--ttl",
      "2m",
      "--subject",
      subject,
      "--scope",
      "orchestration:read",
      "--scope",
      "access:read",
      "--scope",
      "relay:read",
    );
  const { sessionId, token } = issue(mainSubject(base));
  const list = "/api/auth/sessions";
  NodeAssert.equal((await request(info, token, list)).status, 200);
  NodeAssert.equal((await request(info, token, "/api/connect/link-state")).status, 200);
  const relay = await request(info, token, "/api/connect/relay-binding");
  NodeAssert.equal(relay.status, 409);
  NodeAssert.equal((await request(info, "invalid", "/api/connect/relay-binding")).status, 403);
  NodeAssert.equal((await request(info, token, list, { origin: info.origin })).status, 401);
  NodeAssert.equal(
    (await request(info, token, list, { "x-forwarded-for": "127.0.0.1" })).status,
    401,
  );
  NodeAssert.equal(
    (
      await fetch(info.origin + "/api/auth/websocket-ticket", {
        method: "POST",
        headers: { authorization: "Bearer " + token },
        redirect: "error",
      })
    ).status,
    401,
  );
  NodeAssert.equal((await request(info, issue(mainSubject(base + "x")).token, list)).status, 401);
  run("auth", "session", "revoke", sessionId, "--base-dir", base);
  NodeAssert.equal((await request(info, token, list)).status, 401);
  console.log("PASS loopback owner, profile, origin and session revocation");
  const ui = await pair(info);
  await rpc(info, ui, (client) =>
    Effect.gen(function* () {
      const { projectId } = yield* client["projects.ensureScratch"]({});
      const scratch = {
        projectId,
        title: "Fixture",
        modelSelection: { instanceId: "fixture", model: "default" },
        runtimeMode: "approval-required",
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
      };
      const doc = yield* client["orchestration.launchThread"]({
        ...scratch,
        commandId: NodeCrypto.randomUUID(),
        threadId: NodeCrypto.randomUUID(),
        workFormat: "docx",
      });
      NodeAssert.equal(doc.workStarter?.relativePath, "Untitled.docx");
      const file = NodeFS.realpathSync(
        NodePath.join(doc.projection.thread.worktreePath, doc.workStarter.relativePath),
      );
      NodeAssert.ok(file.startsWith(base + NodePath.sep));
      NodeAssert.equal(NodeFS.readFileSync(file).subarray(0, 2).toString(), "PK");
      console.log("PASS owner-requested DOCX starter in managed scratch");
      yield* client["orchestration.launchThread"]({
        ...scratch,
        commandId: NodeCrypto.randomUUID(),
        threadId,
        initialMessage: { text: "Local mock only", attachments: [] },
      });
      const [active] = yield* client["orchestration.subscribeThread"]({ threadId }).pipe(
        Stream.mapEffect((item) =>
          item.kind === "snapshot"
            ? Effect.succeed(item.projection)
            : client["orchestration.getThreadProjection"]({ threadId }),
        ),
        Stream.filter((p) =>
          p.runs.some((r) => ["running", "failed", "completed"].includes(r.status)),
        ),
        Stream.take(1),
        Stream.runCollect,
      );
      NodeAssert.equal(active.runs[0].status, "running");
    }),
  );
  const db = new NodeSqlite.DatabaseSync(NodePath.join(data, "statev2.sqlite"), { readOnly: true });
  try {
    const status = () =>
      db
        .prepare("SELECT status FROM orchestration_v2_projection_runs WHERE thread_id=?")
        .get(threadId)?.status;
    NodeAssert.equal(status(), "running");
    const finished = await sleepUntil("detached completion", () => {
      const s = status();
      return s === "completed" || s === "failed" ? s : null;
    });
    NodeAssert.equal(finished, "completed");
  } finally {
    db.close();
  }
  NodeAssert.equal(read(runtime).pid, info.pid);
  await history(info, ui);
  console.log("PASS scratch task, disconnect in flight, completion and reconnect");
  return ui;
}
async function history(info, token) {
  const projection = await rpc(info, token, (client) =>
    client["orchestration.getThreadProjection"]({ threadId }),
  );
  NodeAssert.equal(projection.runs[0].status, "completed");
  NodeAssert.ok(
    projection.messages.some(
      (m) => m.role === "assistant" && m.text.includes("authoritative answer"),
    ),
  );
}
function setup() {
  NodeFS.mkdirSync(data, { recursive: true, mode: 0o700 });
  assertWorkHome(base, env);
  const providerInstances = Object.fromEntries(
    ["codex", "claudeAgent", "cursor", "fx", "opencode", "antigravity", "kiro", "pi", "muse"].map(
      (driver) => [driver, { driver, enabled: false }],
    ),
  );
  const mock = NodePath.resolve(import.meta.dirname, "acp-mock-agent.ts");
  NodeFS.writeFileSync(
    join("mock.mjs"),
    `process.env.T3_ACP_EMIT_V2_FIDELITY="1";process.env.T3_ACP_INITIALIZE_DELAY_MS="1800";await import(${JSON.stringify(mock)});`,
  );
  providerInstances.fixture = {
    driver: "acpRegistry",
    enabled: true,
    config: { source: "local", commandPath: process.execPath, commandArgs: [join("mock.mjs")] },
  };
  NodeFS.writeFileSync(NodePath.join(data, "settings.json"), JSON.stringify({ providerInstances }));
  NodeFS.writeFileSync(
    NodePath.join(base, "service.env"),
    [
      "T3CODE_TELEMETRY_ENABLED=false",
      "OTEL_SDK_DISABLED=true",
      "SHELL=/bin/sh",
      "TMPDIR=" + home,
      "XDG_CACHE_HOME=" + home,
    ].join("\n"),
  );
}
async function source() {
  version = manifest.version;
  const bundle = join("source");
  NodeFS.mkdirSync(bundle);
  NodeFS.writeFileSync(
    NodePath.join(bundle, "t3"),
    "#!/bin/sh\nexec " +
      quote(process.execPath) +
      " --import " +
      quote(hook) +
      " " +
      quote(src) +
      ' "$@"\n',
    { mode: 0o700 },
  );
  await stageWorkRuntime({
    baseDir: base,
    version,
    source: bundle,
    expected: await runtimeDigest(bundle),
    preflight: async (file) => {
      const result = JSON.parse(
        NodeChildProcess.execFileSync(
          file,
          [
            "__service-preflight",
            "--launcher-protocol",
            "4",
            "--database-path",
            NodePath.join(data, "statev2.sqlite"),
          ],
          opts,
        ),
      );
      NodeAssert.deepEqual(result, { version, status: "ready", launcherProtocol: 4 });
    },
  });
  cli = NodePath.join(base, "runtime/versions", version, "t3");
}
async function packaged(id) {
  const pin = (key) => process.env["ATUM_PROOF_" + id + "_" + key];
  const app = pin("APP");
  NodeAssert.ok(
    // oxlint-disable-next-line t3code/no-global-process-runtime -- Host proof must check the real OS before invoking launchctl.
    process.platform === "darwin" &&
      NodePath.isAbsolute(app) &&
      app.endsWith(".app") &&
      NodeFS.realpathSync(app) === app,
  );
  const dir = NodePath.join(app, "Contents/Resources/work-runtime");
  const entry = NodePath.join(dir, "t3");
  NodeAssert.equal(NodeFS.realpathSync(entry), entry);
  const sha = pin("SHA256");
  NodeAssert.equal(await runtimeDigest(dir), sha);
  const pinned = pin("VERSION");
  NodeAssert.ok(/^\d+\.\d+\.\d+$/.test(pinned));
  const variables = { ATUM_WORK_RUNTIME_VERSION: pinned, ATUM_WORK_RUNTIME_SHA256: sha };
  NodeChildProcess.execFileSync(entry, ["__work-stage"], {
    ...opts,
    env: { ...env, ...variables },
  });
  NodeAssert.equal(
    NodeFS.readFileSync(
      NodePath.join(base, "runtime/versions", pinned, ".atum-sha256"),
      "utf8",
    ).trim(),
    sha,
  );
  cli = entry;
  version = pinned;
  Object.assign(env, variables);
}
async function trial(info, token) {
  const original = version;
  const candidate = "0.1.99";
  if (bundled) await packaged("V2");
  else {
    // A test double accepts the real preflight invocation and dies before opening the DB.
    version = candidate;
    const dir = join("broken");
    NodeFS.mkdirSync(dir);
    NodeFS.writeFileSync(
      NodePath.join(dir, "t3"),
      '#!/bin/sh\n[ "$1" = __service-preflight ] || exit 7\necho \'' +
        JSON.stringify({ version, status: "ready", launcherProtocol: 4 }) +
        "'\n",
      { mode: 0o700 },
    );
    await stageWorkRuntime({
      baseDir: base,
      source: dir,
      expected: await runtimeDigest(dir),
      version,
      preflight: async (file) =>
        NodeAssert.equal(
          JSON.parse(NodeChildProcess.execFileSync(file, ["__service-preflight"], opts)).version,
          version,
        ),
    });
  }
  const targetVersion = version;
  const update = async (current, access) => {
    const result = await rpc(current, access, (client) =>
      client["server.updateServer"]({ targetVersion }),
    );
    NodeAssert.ok(result.updateId);
    NodeAssert.equal(read(state).update.status, "pending");
    return result.updateId;
  };
  const id = await update(info, token);
  const entry = NodePath.join(base, "runtime/versions", targetVersion, "t3");
  NodeAssert.equal(NodeFS.realpathSync(entry), entry);
  NodeAssert.equal(NodeFS.statSync(entry).nlink, 1);
  const mode = NodeFS.statSync(entry).mode & 0o777;
  if (bundled) NodeFS.chmodSync(entry, 0o600);
  version = original;
  const outcome = (id, status) =>
    sleepUntil(status, () => {
      const record = read(state);
      return (
        record.update?.id === id &&
        record.update.status === status &&
        record.activeVersion === version
      );
    });
  await outcome(id, bundled ? "failed" : "rolled-back");
  NodeAssert.match(read(state).update.reason, /^candidate-(start-failed|exited:7)$/);
  const restored = await ready(info);
  NodeAssert.equal((await request(restored, token, "/api/auth/sessions")).status, 401);
  const fresh = await pair(restored);
  await history(restored, fresh);
  console.log("PASS failed trial, database rollback, credential reset and history");
  if (!bundled) return;
  NodeFS.chmodSync(entry, mode);
  version = targetVersion;
  await outcome(await update(restored, fresh), "committed");
  const committed = await ready(restored);
  NodeAssert.equal((await request(committed, fresh, "/api/auth/sessions")).status, 401);
  await history(committed, await pair(committed));
  if (launchd) {
    NodeAssert.ok(
      run("service", "status", "--base-dir", base).includes("installed · t3@" + version),
    );
  }
  console.log("PASS packaged trial commit, launcher and history");
}
try {
  const started = performance.now();
  setup();
  if (bundled) await packaged("V1");
  else await source();
  if (launchd) {
    NodeAssert.ok(!NodeFS.existsSync(unit));
    assertUnloaded();
  } else {
    NodeFS.mkdirSync(NodePath.join(base, "runtime/launcher"), { mode: 0o700 });
    NodeFS.writeFileSync(state, JSON.stringify({ protocol: 4, activeVersion: version }), {
      flag: "wx",
    });
  }
  start();
  const first = await ready();
  console.log(
    "PASS native launcher ownership, setup to ready (ms)",
    Math.round(performance.now() - started),
  );
  let ui = await prove(first);
  let previous = first;
  if (launchd) {
    const status = () => run("service", "status", "--base-dir", base);
    const reconnect = async () => {
      previous = await ready(previous);
      NodeAssert.ok(status().includes("installed · t3@" + version));
      NodeAssert.equal((await request(previous, ui, "/api/auth/sessions")).status, 401);
      ui = await pair(previous);
      await history(previous, ui);
    };
    NodeAssert.ok(status().includes("installed · t3@" + version));
    console.log("PASS launchd install and service status");
    NodeFS.writeFileSync(NodePath.join(base, "runtime/.restart-pending"), version + "\n");
    NodeAssert.ok(status().includes("[restart-pending]"));
    run("__work-stage");
    start();
    await reconnect();
    console.log("PASS packaged repair");
    NodeChildProcess.execFileSync("/bin/launchctl", ["kill", "SIGKILL", target], opts);
    await reconnect();
    console.log("PASS KeepAlive recovery after SIGKILL");
    run("service", "restart", "--base-dir", base);
    await reconnect();
    console.log("PASS service restart, session revocation and history");
  }
  const unused = auth("pairing", "create", "--ttl", "2m").credential;
  await stop();
  const restart = performance.now();
  start();
  const second = await ready(previous);
  console.log("Restart to ready (ms)", Math.round(performance.now() - restart));
  NodeAssert.equal((await request(second, ui, "/api/auth/sessions")).status, 401);
  NodeAssert.ok(!(await exchange(second, unused)).ok);
  const secondUi = await pair(second);
  await history(second, secondUi);
  NodeAssert.ok(!NodeFS.readFileSync(serverLog, "utf8").includes(unused));
  NodeAssert.ok(!/pairingUrl:|\/pair#token=/.test(NodeFS.readFileSync(serverLog, "utf8")));
  console.log("PASS restart, auth reset, history and service logs");
  if (!singleArchive) await trial(second, secondUi);
  await stop();
  NodeAssert.ok(NodeFS.existsSync(NodePath.join(data, "statev2.sqlite")));
  console.log("PASS stop and data retention");
  if (singleArchive)
    console.log("PASS single-archive launchd proof (no upgrade or rollback trial)");
} catch (error) {
  // NodeChildProcess.execFileSync and RPC errors may include credentials or a single-use WebSocket ticket.
  process.exitCode = 1;
  console.error("Fixture operation failed", sites(error));
} finally {
  await stop().catch((error) => {
    throw new Error("Fixture cleanup failed " + sites(error));
  });
  NodeFS.rmSync(home, { recursive: true, force: true });
}
