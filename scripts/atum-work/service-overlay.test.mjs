import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import * as NodeURL from "node:url";
import { planBrand, readBrandMap } from "./brand.mjs";
import { planWorkService } from "./service-overlay.mjs";
import { compareExactServiceVersions } from "../../apps/server/src/cloud/serviceProtocol.ts";
import {
  assertRepairVersion,
  assertWorkHome,
  bundledWorkRuntime,
  isWorkService,
  runtimeDigest,
  stageWorkRuntime,
  verifyWorkRuntime,
  workServiceLabel,
  workReconnectIdentity,
  workSelection,
} from "../../apps/server/src/atum/workService.ts";

function fixture(t) {
  const home = NodeFS.realpathSync(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "work-overlay-")),
  );
  t.after(() => NodeFS.rmSync(home, { recursive: true, force: true }));
  const baseDir = NodePath.join(
    home,
    "Library/Application Support/Atum/WorkServices",
    "a".repeat(64),
  );
  NodeFS.mkdirSync(baseDir, { recursive: true, mode: 0o700 });
  const env = {
    HOME: home,
    T3CODE_HOME: baseDir,
    T3_BOOT_SERVICE_UNIT: workServiceLabel(baseDir) + ".plist",
  };
  return { home, baseDir, env };
}
NodeTest.test(
  "archive overlay composes with the exact brand map and renders native per-profile launchd units",
  async (t) => {
    const repo = NodePath.resolve(import.meta.dirname, "../..");
    const writes = planBrand(repo, readBrandMap(NodePath.join(repo, "atum-work/brand.json")));
    planWorkService(repo, writes);
    NodeAssert.throws(() => planWorkService(repo, writes), /anchor changed/);
    const { home, baseDir, env } = fixture(t);
    const old = process.env.T3CODE_HOME;
    t.after(() => {
      if (old === undefined) delete process.env.T3CODE_HOME;
      else process.env.T3CODE_HOME = old;
    });
    process.env.T3CODE_HOME = baseDir;
    await import("./service-source.mjs");
    const boot = await import("../../apps/server/src/cloud/bootService.ts");
    const plist = boot.renderBootServicePlist(
      {
        program: [NodePath.join(baseDir, "runtime/launcher/t3"), "__service-launcher"],
        baseDir,
        logPath: NodePath.join(home, "log"),
      },
      { homeDir: home, environmentPath: "/usr/bin:/bin" },
    );
    NodeAssert.equal(boot.BOOT_SERVICE_PLIST_FILE, env.T3_BOOT_SERVICE_UNIT);
    for (const value of [
      workServiceLabel(baseDir),
      env.T3_BOOT_SERVICE_UNIT,
      baseDir,
      "127.0.0.1",
      home,
    ])
      NodeAssert.ok(plist.includes("<string>" + value + "</string>"));
    NodeAssert.ok(!plist.includes("com.t3tools"));
    NodeAssert.ok(
      !writes
        .get(NodePath.join(repo, "apps/server/src/cloud/bootService.ts"))
        .after.includes("ensurePinnedRuntimeInstalled("),
    );
    const binMainAfter = writes.get(NodePath.join(repo, "apps/server/src/binMain.ts")).after;
    const matrixDispatchIdx = binMainAfter.indexOf('"matrix-bridge"');
    const workStageIdx = binMainAfter.indexOf('if (command === "__work-stage") {');
    NodeAssert.ok(matrixDispatchIdx >= 0, "Expected matrix-bridge dispatch in patched binMain.ts");
    NodeAssert.ok(workStageIdx >= 0, "Expected __work-stage branch in patched binMain.ts");
    NodeAssert.ok(
      matrixDispatchIdx < workStageIdx,
      "Expected matrix-bridge SEA child dispatch right before __work-stage",
    );
  },
);

NodeTest.test(
  "patched binMain.ts dispatches matrix-bridge/engine-child.mjs only on exact path with active IPC and argv.length === 3",
  async (t) => {
    const repo = NodePath.resolve(import.meta.dirname, "../..");
    const temp = NodeFS.realpathSync(
      NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "work-sea-r1-")),
    );
    t.after(() => NodeFS.rmSync(temp, { recursive: true, force: true }));

    const binDir = NodePath.join(temp, "bin");
    const bridgeDir = NodePath.join(binDir, "matrix-bridge");
    NodeFS.mkdirSync(bridgeDir, { recursive: true });
    const fakeExecPath = NodePath.join(binDir, "t3");
    const engineChildPath = NodePath.join(bridgeDir, "engine-child.mjs");
    const otherBridgePath = NodePath.join(bridgeDir, "other.mjs");
    const outsideScriptPath = NodePath.join(temp, "evil.mjs");
    const markerPath = NodePath.join(temp, "ran.txt");

    NodeFS.writeFileSync(
      engineChildPath,
      `import * as fs from "node:fs";
fs.writeFileSync(${JSON.stringify(markerPath)}, "engine-child");
process.send?.({ dispatched: "engine-child" });
`,
    );
    NodeFS.writeFileSync(
      otherBridgePath,
      `import * as fs from "node:fs";
fs.writeFileSync(${JSON.stringify(markerPath)}, "other");
`,
    );
    NodeFS.writeFileSync(
      outsideScriptPath,
      `import * as fs from "node:fs";
fs.writeFileSync(${JSON.stringify(markerPath)}, "outside");
`,
    );

    const harnessPath = NodePath.join(temp, "harness.mjs");
    const serviceSourceUrl = NodeURL.pathToFileURL(
      NodePath.join(repo, "scripts/atum-work/service-source.mjs"),
    ).href;
    const binMainUrl = NodeURL.pathToFileURL(
      NodePath.join(repo, "apps/server/src/binMain.ts"),
    ).href;
    const binCliUrl = NodeURL.pathToFileURL(NodePath.join(repo, "apps/server/src/binCli.ts")).href;
    const outboundHttpUrl = NodeURL.pathToFileURL(
      NodePath.join(repo, "apps/server/src/outboundHttp.ts"),
    ).href;
    const consoleStdinUrl = NodeURL.pathToFileURL(
      NodePath.join(repo, "apps/server/src/cli/consoleStdin.ts"),
    ).href;
    const cliCompileCacheUrl = NodeURL.pathToFileURL(
      NodePath.join(repo, "apps/server/src/cliCompileCache.ts"),
    ).href;

    NodeFS.writeFileSync(
      harnessPath,
      `import * as NodeModule from "node:module";
await import(${JSON.stringify(serviceSourceUrl)});
NodeModule.registerHooks({
  load(url, context, next) {
    if (url === ${JSON.stringify(binCliUrl)}) {
      return { source: "export function runCli() { process.exit(42); }", format: "module", shortCircuit: true };
    }
    if (url === ${JSON.stringify(outboundHttpUrl)}) {
      return { source: "export function ignoreMacosTypeOfServiceEinval() {} export function extendConnectionAttemptTimeout() {}", format: "module", shortCircuit: true };
    }
    if (url === ${JSON.stringify(consoleStdinUrl)}) {
      return { source: "export function attachConsoleStdin() {}", format: "module", shortCircuit: true };
    }
    if (url === ${JSON.stringify(cliCompileCacheUrl)}) {
      return { source: "export function enableCliCompileCache() {}", format: "module", shortCircuit: true };
    }
    return next(url, context);
  },
});
Object.defineProperty(process, "execPath", { value: ${JSON.stringify(fakeExecPath)}, configurable: true });
const { runCliCommand } = await import(${JSON.stringify(binMainUrl)});
await runCliCommand();
`,
    );

    const runCase = ({ withIpc, args }) =>
      new Promise((resolve, reject) => {
        const messages = [];
        const child = withIpc
          ? NodeChildProcess.fork(harnessPath, args, { stdio: ["ignore", "pipe", "pipe", "ipc"] })
          : NodeChildProcess.spawn(process.execPath, [harnessPath, ...args], {
              stdio: ["ignore", "pipe", "pipe"],
            });
        let stderr = "";
        child.stderr?.on("data", (chunk) => {
          stderr += String(chunk);
        });
        child.on("message", (msg) => messages.push(msg));
        child.on("error", reject);
        child.on("exit", (code) => resolve({ code, messages, stderr }));
      });

    // Allowed: active IPC, exact argv.length === 3, exact dirname(execPath)/matrix-bridge/engine-child.mjs
    const ok = await runCase({ withIpc: true, args: [engineChildPath] });
    NodeAssert.equal(ok.code, 0, `Expected exit 0, stderr: ${ok.stderr}`);
    NodeAssert.deepEqual(ok.messages, [{ dispatched: "engine-child" }]);
    NodeAssert.equal(NodeFS.readFileSync(markerPath, "utf8"), "engine-child");
    NodeFS.rmSync(markerPath, { force: true });

    // Rejected: non-IPC (process.connected is false / no process.send)
    const nonIpc = await runCase({ withIpc: false, args: [engineChildPath] });
    NodeAssert.equal(nonIpc.code, 42, `Expected fallback exit 42, stderr: ${nonIpc.stderr}`);
    NodeAssert.equal(NodeFS.existsSync(markerPath), false);

    // Rejected: wrong argv.length (extra argument)
    const extraArg = await runCase({ withIpc: true, args: [engineChildPath, "--extra"] });
    NodeAssert.equal(extraArg.code, 42, `Expected fallback exit 42, stderr: ${extraArg.stderr}`);
    NodeAssert.equal(NodeFS.existsSync(markerPath), false);

    // Rejected: arbitrary scripts outside or sibling to engine-child.mjs, or unnormalized traversal
    for (const badPath of [
      outsideScriptPath,
      otherBridgePath,
      NodePath.join(bridgeDir, "..", "matrix-bridge", "engine-child.mjs") + "/../engine-child.mjs",
    ]) {
      const denied = await runCase({ withIpc: true, args: [badPath] });
      NodeAssert.equal(
        denied.code,
        42,
        `Expected fallback exit 42 for ${badPath}, stderr: ${denied.stderr}`,
      );
      NodeAssert.equal(NodeFS.existsSync(markerPath), false);
    }

    // Rejected: the exact path, but replaced with a link to another script
    NodeFS.rmSync(engineChildPath);
    NodeFS.symlinkSync(outsideScriptPath, engineChildPath);
    const linked = await runCase({ withIpc: true, args: [engineChildPath] });
    NodeAssert.equal(linked.code, 1);
    NodeAssert.match(linked.stderr, /work-matrix-bridge-link/);
    NodeAssert.equal(NodeFS.existsSync(markerPath), false);
  },
);
NodeTest.test(
  "stock, mismatched, unmanaged, company, symlink and public homes cannot claim Work identity",
  (t) => {
    const { baseDir, env } = fixture(t);
    NodeAssert.ok(isWorkService(baseDir, env));
    NodeAssert.ok(!isWorkService("/stock", {}));
    NodeAssert.throws(() => isWorkService(baseDir, {}));
    for (const unit of [
      "com.t3tools.t3code.service.plist",
      workServiceLabel(baseDir + "b") + ".plist",
    ])
      NodeAssert.throws(() => isWorkService(baseDir, { ...env, T3_BOOT_SERVICE_UNIT: unit }));
    NodeAssert.throws(() => assertWorkHome(baseDir, { ...env, ATUM_COMPANY_MODE: "1" }));
    NodeFS.chmodSync(baseDir, 0o755);
    NodeAssert.throws(() => assertWorkHome(baseDir, env));
    NodeFS.chmodSync(baseDir, 0o700);
    NodeFS.symlinkSync(env.HOME, NodePath.join(baseDir, "runtime"));
    NodeAssert.throws(() => assertWorkHome(baseDir, env));
    NodeAssert.throws(() => bundledWorkRuntime("1.0.0"));
  },
);
NodeTest.test(
  "only publish preflighted immutable local versions and never repair around the launcher",
  async (t) => {
    const { home, baseDir } = fixture(t);
    const source = NodePath.join(home, "runtime");
    NodeFS.mkdirSync(source);
    NodeFS.writeFileSync(NodePath.join(source, "t3"), "fixture", { mode: 0o700 });
    const version = "1.2.3";
    const expected = await runtimeDigest(source);
    const root = NodePath.join(baseDir, "runtime/versions", version);
    let checked = 0;
    const input = {
      baseDir,
      source,
      expected,
      version,
      preflight: async (entry) => {
        checked++;
        NodeAssert.equal(NodeFS.readFileSync(entry, "utf8"), "fixture");
      },
    };
    await NodeAssert.rejects(stageWorkRuntime({ ...input, version: "../bad" }));
    await NodeAssert.rejects(stageWorkRuntime({ ...input, expected: "a".repeat(64) }));
    await NodeAssert.rejects(
      stageWorkRuntime({
        ...input,
        preflight: async () => {
          throw new Error("blocked");
        },
      }),
      /blocked/,
    );
    NodeAssert.ok(!NodeFS.existsSync(root));
    NodeFS.symlinkSync(baseDir, NodePath.join(source, "link"));
    await NodeAssert.rejects(runtimeDigest(source), /runtime-link/);
    NodeFS.unlinkSync(NodePath.join(source, "link"));
    await stageWorkRuntime(input);
    await stageWorkRuntime(input);
    NodeAssert.equal(checked, 2);
    // RPC must get a turn while the running service verifies an update. No timing threshold.
    let responsive = false;
    setImmediate(() => {
      responsive = true;
    });
    await verifyWorkRuntime(baseDir, version, expected);
    NodeAssert.ok(responsive);
    NodeFS.appendFileSync(NodePath.join(root, "t3"), "damage");
    await NodeAssert.rejects(stageWorkRuntime(input), /integrity/);
    NodeAssert.equal(checked, 2);
    const state = NodePath.join(baseDir, "runtime/service-state.json");
    NodeFS.writeFileSync(state, JSON.stringify({ protocol: 4, activeVersion: version }), {
      mode: 0o600,
    });
    assertRepairVersion(baseDir, version);
    NodeAssert.throws(() => assertRepairVersion(baseDir, "1.2.4"));
    NodeFS.writeFileSync(state, "{}");
    NodeAssert.throws(() => assertRepairVersion(baseDir, version));
  },
);

NodeTest.test(
  "legacy, missing, mismatched and foreign selections cannot authorize reconnect",
  (t) => {
    const { baseDir, env } = fixture(t);
    const dir = NodePath.join(baseDir, "runtime");
    NodeFS.mkdirSync(dir);
    const file = NodePath.join(dir, "service-state.json");
    NodeAssert.throws(() => workSelection(baseDir));
    const activeVersion = "1.2.3";
    for (const state of [
      { protocol: 3, activeVersion },
      {
        protocol: 4,
        activeVersion,
        update: {
          id: "../../unsafe",
          fromVersion: activeVersion,
          targetVersion: "1.2.4",
          status: "pending",
          dbPath: "/foreign",
        },
      },
    ]) {
      NodeFS.writeFileSync(file, JSON.stringify(state), { mode: 0o600 });
      NodeAssert.throws(() => workSelection(baseDir));
    }
    NodeFS.writeFileSync(file, JSON.stringify({ protocol: 4, activeVersion }), { mode: 0o600 });
    NodeAssert.equal(workReconnectIdentity(baseDir, env), undefined);
    NodeAssert.equal(
      workReconnectIdentity(baseDir, {
        ...env,
        T3_SERVICE_LAUNCHER_CONTEXT: JSON.stringify({ protocol: 4, childVersion: "1.2.4" }),
      }),
      undefined,
    );
  },
);

NodeTest.test(
  "hosted archive workflow gates optional two-version launchd proof without weakening defaults",
  () => {
    NodeAssert.ok(compareExactServiceVersions("0.1.60", "0.1.17") > 0);
    NodeAssert.equal(compareExactServiceVersions("0.1.17", "0.1.17"), 0);
    NodeAssert.ok(compareExactServiceVersions("0.1.17", "0.1.60") < 0);

    const repo = NodePath.resolve(import.meta.dirname, "../..");
    const workflow = NodeFS.readFileSync(
      NodePath.join(repo, ".github/workflows/atum-work-archive.yml"),
      "utf8",
    );
    NodeAssert.match(workflow, /^permissions:\n  contents: read$/m);
    NodeAssert.doesNotMatch(workflow, /secrets\.|contents:\s*write|write-all/);
    NodeAssert.equal(workflow.match(/^  [a-z0-9_-]+:\n    runs-on:/gm)?.length, 1);
    NodeAssert.match(
      workflow,
      /upgrade_launchd:\n[\s\S]*?type: boolean\n\s+default: false\n\s+required: false/,
    );
    NodeAssert.match(
      workflow,
      /if: \$\{\{ github\.event_name == 'workflow_dispatch' && inputs\.upgrade_launchd == true \}\}/,
    );
    for (const token of [
      "compareExactServiceVersions",
      "--disposable-archive",
      'ATUM_PROOF_HOST:-}" = "github-hosted"',
      'GITHUB_ACTIONS:-}" = "true"',
      "runtimeDigest",
      "ATUM_PROOF_LAUNCHD=disposable-mac",
      "ATUM_PROOF_V1_APP=",
      "ATUM_PROOF_V1_VERSION=",
      "ATUM_PROOF_V1_SHA256=",
      "ATUM_PROOF_V2_APP=",
      "ATUM_PROOF_V2_VERSION=",
      "ATUM_PROOF_V2_SHA256=",
      "node apps/server/scripts/verify-work-service.mjs",
      "retention-days: 5",
    ]) {
      NodeAssert.ok(workflow.includes(token), `Missing expected workflow guard: ${token}`);
    }
    const upload = workflow.split("uses: actions/upload-artifact@")[1] ?? "";
    NodeAssert.equal(workflow.split("uses: actions/upload-artifact@").length, 2);
    NodeAssert.ok(upload.includes("name: atum-work-${{ env.WORK_VERSION }}-darwin-arm64"));
    NodeAssert.ok(!upload.includes("upgrade-v1"));
    for (const block of workflow.matchAll(/^ {8}run: \|\n((?: {10}.*\n|\n)*)/gm)) {
      NodeAssert.doesNotMatch(block[1] ?? "", /\$\{\{/);
    }
  },
);
