import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

// The Work archive alone owns LaunchAgents. Keep stock CLI and development builds upstream.
export function planWorkService(repo, writes) {
  function replace(module, from, to) {
    const file = NodePath.join(repo, "apps/server/src", module);
    const before = writes.get(file)?.before ?? NodeFS.readFileSync(file);
    const text = writes.get(file)?.after ?? before.toString("utf8");
    NodeAssert.equal(text.split(from).length, 2, `Work service anchor changed: ${module}: ${from}`);
    writes.set(file, { before, after: text.replace(from, () => to) });
  }
  replace(
    "binMain.ts",
    '  if (command === "__remove-worktree-contents") {',
    `  if (process.argv.length === 3 && process.connected && typeof process.send === "function") {
    const path = await import("node:path");
    const matrixBridgeChild = path.join(
      path.dirname(process.execPath),
      "matrix-bridge",
      "engine-child.mjs",
    );
    if (command === matrixBridgeChild) {
      const { realpathSync } = await import("node:fs");
      const realDir = realpathSync(path.dirname(process.execPath));
      if (
        realpathSync(matrixBridgeChild) !== path.join(realDir, "matrix-bridge", "engine-child.mjs")
      )
        throw new Error("work-matrix-bridge-link");
      const { pathToFileURL } = await import("node:url");
      await import(pathToFileURL(matrixBridgeChild).href);
      return;
    }
  }
  if (command === "__work-stage") {
    const { stageCurrentBundle } = await import("./atum/workServiceInstall.ts");
    await stageCurrentBundle();
    return;
  }
  if (command === "service") {
    const { assertWorkHome } = await import("./atum/workService.ts");
    assertWorkHome(process.env.T3CODE_HOME ?? "");
  }
  if (command === "update") throw new Error("work-service-bundle-only");
  if (command === "__remove-worktree-contents") {`,
  );
  const launcher = "serviceLauncher.ts";
  replace(
    launcher,
    "const HANDOFF_DELAY_MS = 2_000;",
    `import { clearWorkTrust, isWorkService, verifyWorkRuntime, workSelection } from "./atum/workService.ts";
const HANDOFF_DELAY_MS = 2_000;`,
  );
  replace(
    launcher,
    "    const environment = await readServiceEnvironment(baseDir, managerEnvironment);",
    `    if (options.serviceUnit !== undefined || !isWorkService(baseDir, process.env)) throw new Error("work-service-unit");
    workSelection(baseDir);
    const environment = await readServiceEnvironment(baseDir, managerEnvironment);`,
  );
  replace(
    launcher,
    "    const paths = runtimePaths(this.#baseDir, version);",
    `    await verifyWorkRuntime(this.#baseDir, version);
    if (this.#stopping) return;
    const paths = runtimePaths(this.#baseDir, version);`,
  );
  replace(
    launcher,
    "    await restoreDatabaseBackup(this.#baseDir, pending);",
    `    clearWorkTrust(this.#baseDir);
    await restoreDatabaseBackup(this.#baseDir, pending);`,
  );
  const boot = "cloud/bootService.ts";
  replace(
    boot,
    "    `    <key>PATH</key>`,",
    `    \`    <key>HOME</key>\`,
    \`    <string>\${escapeXmlText(options.homeDir)}</string>\`,
    \`    <key>T3CODE_HOST</key>\`,
    \`    <string>127.0.0.1</string>\`,
    \`    <key>PATH</key>\`,`,
  );
  replace(
    boot,
    'export const BOOT_SERVICE_LAUNCHD_LABEL = "com.t3tools.t3code.service";',
    `import { assertWorkHome, clearWorkTrust, workServiceLabel } from "../atum/workService.ts";
import { ensureBundledRuntime, workLaunchdStep } from "../atum/workServiceInstall.ts";
export const BOOT_SERVICE_LAUNCHD_LABEL = workServiceLabel(process.env.T3CODE_HOME);`,
  );
  replace(
    boot,
    '  const uninstall: BootService["Service"]["uninstall"] = Effect.gen(function* () {',
    `  const uninstall: BootService["Service"]["uninstall"] = Effect.gen(function* () {
    assertWorkHome(input.baseDir);
    clearWorkTrust(input.baseDir);`,
  );
  replace(
    boot,
    "      (entry) => {\n        const run =",
    `      (original) => {
        const entry = workLaunchdStep(original, runner,
          path.join(input.baseDir, "userdata", "server-owner.sqlite"), BootServiceCommandError);
        const run =`,
  );
  replace(boot, "  ensurePinnedRuntimeInstalled,\n", "");
  replace(boot, "yield* ensurePinnedRuntimeInstalled({", "yield* ensureBundledRuntime({");
  replace(
    boot,
    "    return launchdManager({",
    `    try { assertWorkHome(input.baseDir); } catch { return undefined; }
    if (input.homeDir !== process.env.HOME) return undefined;
    return launchdManager({`,
  );
}
