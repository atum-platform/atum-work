import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import { assertWorkBrandText } from "../../packages/shared/src/workBrandCheck.ts";
import { runtimeDigest } from "../../apps/server/src/atum/workService.ts";
import { readBrandMap } from "./brand.mjs";
import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import * as NodeTimersPromises from "node:timers/promises";

const [archive, expectedName, mode] = process.argv.slice(2);
NodeAssert.ok(
  archive &&
    expectedName &&
    process.argv.length <= 5 &&
    (mode === undefined || mode === "--disposable-archive"),
  "Usage: node scripts/atum-work/smoke.mjs <archive> <display-name> [--disposable-archive]",
);
if (mode)
  NodeAssert.ok(
    process.env.ATUM_PROOF_HOST === "github-hosted" && process.env.GITHUB_ACTIONS === "true",
    "Disposable archive proof requires hosted CI",
  );
const requireWeb = NodeModule.createRequire(
  new URL("../../apps/web/package.json", import.meta.url),
);
const { chromium } = requireWeb("playwright");
using scratch = NodeFS.mkdtempDisposableSync(NodePath.join(NodeOS.tmpdir(), "atum-work-smoke-"));
const temp = NodeFS.realpathSync(scratch.path);
let browser;
let child;
let exit;
let verifyService;
async function stopServer() {
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    child.kill("SIGTERM");
    const stopped = await Promise.race([
      exit.then(() => true),
      NodeTimersPromises.setTimeout(5_000, false, { ref: false }),
    ]);
    if (!stopped) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch (error) {
        if (error.code !== "ESRCH") console.error("Could not stop the smoke process group");
      }
      await exit;
    }
  }
}
try {
  NodeChildProcess.execFileSync("/usr/bin/tar", ["-xzf", NodePath.resolve(archive), "-C", temp]);
  const [name, ...rest] = NodeFS.readdirSync(temp);
  NodeAssert.ok(name && rest.length === 0, "Expected one runtime root");
  const root = NodePath.join(temp, name);
  const json = (file) => JSON.parse(NodeFS.readFileSync(NodePath.join(root, file), "utf8"));
  const source = (file) => NodeFS.readFileSync(new URL("../../" + file, import.meta.url));
  for (const notice of ["LICENSE", "NOTICE"]) {
    NodeAssert.deepEqual(NodeFS.readFileSync(NodePath.join(root, notice)), source(notice));
  }
  const members = NodeFS.readdirSync(root, { recursive: true });
  NodeAssert.ok(!members.some((member) => /\.(?:app|ipa|apk|aab)(?:\/|$)/iu.test(member)));
  const { data: brand } = readBrandMap(
    new URL("../../atum-work/brand.json", import.meta.url).pathname,
  );
  for (const [file, asset] of Object.entries(brand.icons)) {
    NodeAssert.deepEqual(
      NodeFS.readFileSync(NodePath.join(root, "client", file)),
      source("atum-work/" + asset),
    );
  }
  const manifest = json("client/manifest.webmanifest");
  NodeAssert.equal(manifest.name, expectedName);
  assertWorkBrandText("packaged web manifest", JSON.stringify(manifest));

  NodeAssert.match(
    NodeFS.readFileSync(NodePath.join(root, "LICENSE"), "utf8"),
    /Copyright \(c\) 2026 T3 Tools Inc\./,
  );
  NodeAssert.match(
    NodeFS.readFileSync(NodePath.join(root, "licenses", "Node-LICENSE"), "utf8"),
    /Node\.js/,
  );
  NodeAssert.ok(json("licenses/runtime-npm.json").entries.length > 0);
  NodeAssert.ok(json("licenses/resource-monitor/inventory.json").length > 0);
  NodeAssert.ok(json("client/third-party-licenses.json").entries.length > 0);

  const executable = NodePath.join(root, "t3");
  const monitor = NodePath.join(root, "resource-monitor", "t3-resource-monitor");
  for (const binary of [executable, monitor]) {
    NodeAssert.match(
      NodeChildProcess.execFileSync("/usr/bin/file", [binary], { encoding: "utf8" }),
      /arm64/,
    );
  }
  NodeChildProcess.execFileSync("/usr/bin/codesign", ["--verify", executable]);
  NodeChildProcess.execFileSync("/usr/bin/codesign", ["--verify", monitor]);

  // Verify post-strip native addons dlopen cleanly and offline CJK whole fonts match integrity.
  const stagedNodeModules = NodePath.join(root, "node_modules");
  if (NodeFS.existsSync(stagedNodeModules)) {
    const requireStaged = NodeModule.createRequire(
      NodePath.join(stagedNodeModules, "package.json"),
    );
    for (const nativePkg of ["node-pty", "koffi", "ffi-rs"]) {
      if (NodeFS.existsSync(NodePath.join(stagedNodeModules, nativePkg))) {
        const loaded = requireStaged(nativePkg);
        NodeAssert.ok(
          loaded != null,
          `Staged native addon failed to load after strip: ${nativePkg}`,
        );
      }
    }
    const cjkAssetsDir = NodePath.join(stagedNodeModules, "@betteroffice", "fonts-cjk", "assets");
    if (NodeFS.existsSync(cjkAssetsDir)) {
      const cjkFonts = NodeFS.readdirSync(cjkAssetsDir)
        .filter((file) => file.endsWith(".otf.zst"))
        .sort();
      NodeAssert.ok(
        cjkFonts.length >= 5,
        `Expected >= 5 offline CJK whole fonts in staged archive, found ${cjkFonts.length}`,
      );
      for (const fontFile of cjkFonts) {
        const bytes = NodeFS.readFileSync(NodePath.join(cjkAssetsDir, fontFile));
        NodeAssert.ok(bytes.byteLength > 0, `Empty CJK font file: ${fontFile}`);
        const digest = NodeCrypto.createHash("sha256").update(bytes).digest("hex");
        NodeAssert.match(digest, /^[0-9a-f]{64}$/u, `Invalid SHA-256 digest for ${fontFile}`);
      }
    }
  }
  const digest = mode ? await runtimeDigest(root) : undefined;
  const cwd = NodePath.join(temp, "workspace");
  const home = NodePath.join(temp, "home");
  NodeFS.mkdirSync(cwd);
  NodeFS.mkdirSync(home, { mode: 0o700 });
  const env = {
    PATH: "/usr/bin:/bin",
    HOME: home,
    XDG_CACHE_HOME: home,
    TMPDIR: home,
    T3CODE_HOME: NodePath.join(home, ".work"),
    ATUM_WORK_VERIFY_BRAND: "true",
  };
  const version = NodeChildProcess.execFileSync(executable, ["--version"], {
    cwd,
    env,
    encoding: "utf8",
  });
  const pinned = /\bv(\d+\.\d+\.\d+)\b/.exec(version)?.[1];
  NodeAssert.ok(pinned, "Missing packaged version");
  NodeAssert.equal(NodePath.basename(archive), `atum-work-${pinned}-darwin-arm64.tar.gz`);
  if (process.env.WORK_VERSION) NodeAssert.equal(process.env.WORK_VERSION, "v" + pinned);
  const workCli = NodePath.join(root, "atum");
  const help = NodeChildProcess.execFileSync(workCli, ["work", "--help"], {
    cwd,
    env,
    encoding: "utf8",
  });
  assertWorkBrandText("packaged Work CLI help", help);
  NodeAssert.equal(
    NodeChildProcess.execFileSync(workCli, ["work", "--version"], { cwd, env, encoding: "utf8" }),
    version,
  );

  // The login shell can expand PATH. Both probes run without outbound internet
  // and can only execute the archive, OS tools, test Node and this inert CLI.
  const probe = NodePath.join(temp, "probe");
  const stub = NodePath.join(probe, "codex");
  const launch = (environment, workspace) => {
    child = NodeChildProcess.spawn(
      "/usr/bin/sandbox-exec",
      [
        "-D",
        `WORK=${executable}`,
        "-D",
        `NODE=${process.execPath}`,
        "-D",
        `STUB=${stub}`,
        "-p",
        `(version 1)(allow default)
         (deny network-outbound (remote tcp) (remote udp))
         (allow network-outbound (remote ip "localhost:*"))
         (deny process-exec)
         (allow process-exec (subpath "/bin") (subpath "/usr/bin") (subpath "/usr/sbin")
            (literal (param "WORK")) (literal (param "NODE")) (literal (param "STUB")))`,
        executable,
        "--mode",
        "web",
        "--no-browser",
        "--host",
        "127.0.0.1",
      ],
      { cwd: workspace, env: environment, detached: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    exit = NodeEvents.once(child, "close");
  };
  launch(env, cwd);
  let stdoutGrants = 0;
  let stderr = "";
  const stdoutForwarded = [];
  child.stderr.setEncoding("utf8").on("data", (chunk) => {
    stderr += chunk;
  });
  const stdout = NodeReadline.createInterface({ input: child.stdout });
  let acceptPairingUrl;
  const seen = new Promise((accept) => {
    acceptPairingUrl = accept;
  });
  stdout.on("line", (line) => {
    const pairing =
      /^\s*pairingUrl:\s*(http:\/\/127\.0\.0\.1:\d+\/pair#token=[A-Za-z0-9_-]+)\s*$/.exec(line);
    if (pairing) {
      stdoutGrants++;
      acceptPairingUrl(pairing[1]);
      return;
    }
    stdoutForwarded.push(line);
  });
  const pairingUrl = await Promise.race([
    seen,
    exit.then(() => null),
    NodeTimersPromises.setTimeout(25_000, null, { ref: false }),
  ]);
  NodeAssert.ok(pairingUrl, "Packaged server did not provide a startup grant");
  const { origin, hash } = new URL(pairingUrl);

  browser = await chromium.launch();
  const page = await browser.newPage();
  await page.addInitScript(() => {
    window.__atumSmokeStartupPhases = [];
    window.atumWork = {
      reportSidebar: async () => {},
      reportStartupPhase: async (phase) => {
        window.__atumSmokeStartupPhases.push(phase);
      },
    };
  });
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  );
  try {
    await page.goto(pairingUrl, { timeout: 15_000 });
  } catch {
    throw new Error("Could not load the packaged pairing view");
  }
  await page
    .waitForFunction(
      async () => {
        const session = await fetch("/api/auth/session").then((response) => response.json());
        return session.authenticated === true && !window.location.hash;
      },
      undefined,
      { timeout: 15_000 },
    )
    .catch(() => {
      throw new Error("Packaged view did not pair");
    });
  await page.waitForSelector('[data-slot="sidebar"]', { state: "attached", timeout: 15_000 });
  NodeAssert.ok(new URL(page.url()).pathname !== "/welcome", "Fresh home showed onboarding");
  NodeAssert.ok(
    (await page.title()).includes(expectedName),
    "The document title did not use the brand map",
  );
  const expectedInstructions = NodeFS.readFileSync(
    new URL("../../docs/user/agent-instructions.txt", import.meta.url),
    "utf8",
  );
  const instructions = await page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const socket = new WebSocket(
          `${location.origin.replace(/^http/, "ws")}/ws?orchestrationProtocol=2`,
        );
        const timeout = setTimeout(() => {
          socket.close();
          reject(new Error("Settings RPC timed out"));
        }, 10_000);
        socket.onopen = () =>
          socket.send(
            JSON.stringify({
              _tag: "Request",
              // Effect 4.2 RPC request ids are numeric strings; a non-numeric id is never answered.
              id: "1",
              tag: "work.settings.get",
              payload: {},
              headers: [],
            }),
          );
        socket.onmessage = ({ data }) => {
          const messages = JSON.parse(data);
          for (const message of Array.isArray(messages) ? messages : [messages]) {
            if (message._tag !== "Exit" || message.requestId !== "1") continue;
            clearTimeout(timeout);
            socket.close();
            if (message.exit?._tag !== "Success") reject(new Error("Settings RPC failed"));
            else resolve(message.exit.value.agentInstructions);
          }
        };
        socket.onerror = () => {
          clearTimeout(timeout);
          reject(new Error("Settings RPC socket failed"));
        };
      }),
  );
  NodeAssert.equal(instructions, expectedInstructions, "Fresh packaged HOME lost Atum orientation");
  console.log("Fresh packaged HOME resolves automatic B1 orientation exactly.");
  await page.waitForFunction(
    () =>
      ["ws-connected", "providers-ready", "threads-painted"].every((phase) =>
        window.__atumSmokeStartupPhases.includes(phase),
      ),
    undefined,
    { timeout: 15_000 },
  );
  const phases = await page.evaluate(() => window.__atumSmokeStartupPhases);
  NodeAssert.equal(new Set(phases).size, phases.length, "Startup phases repeated");
  console.log(`Packaged startup reports: ${phases.join(", ")}.`);
  const readScreen = async (id) => {
    const visible = await page.evaluate(() => ({
      title: document.title,
      text: document.body.innerText,
      attributes: Array.from(document.querySelectorAll("[aria-label], [alt], [title], a[href]"))
        .filter((element) => element.getClientRects().length > 0)
        .flatMap((element) =>
          ["aria-label", "alt", "title", "href"].map((name) => element.getAttribute(name)),
        )
        .filter(Boolean),
    }));
    assertWorkBrandText(id + " title", visible.title);
    assertWorkBrandText(id + " text", visible.text);
    for (const [index, attribute] of visible.attributes.entries()) {
      assertWorkBrandText(id + " attribute " + index, attribute);
    }
  };
  await readScreen("Work home");
  for (const section of [
    "about",
    "general",
    "connections",
    "providers",
    "integrations",
    "source-control",
    "appearance",
  ]) {
    await page.goto(new URL("/settings/" + section, origin).href);
    await page.locator("[data-settings-page-scroll]").waitFor({ timeout: 15_000 });
    await readScreen("Work settings / " + section);
  }

  const connectHelp = NodeChildProcess.execFileSync(executable, ["connect", "--help"], {
    cwd,
    env,
    encoding: "utf8",
    timeout: 10_000,
  });
  NodeAssert.match(connectHelp, /unavailable in builds without public configuration/);
  NodeAssert.ok(
    /Work presentation verified/.test(stdoutForwarded.join("\n") + stderr),
    "Work presentation verification missing",
  );
  NodeAssert.equal(stdoutGrants, 1);
  const token = new URLSearchParams(hash.slice(1)).get("token");
  NodeAssert.ok(
    token && !stdoutForwarded.some((line) => line.includes(token)) && !stderr.includes(token),
    "Pairing grant leaked outside the consumed stdout line",
  );
  console.log(
    "Packaged arm64 runtime paired on loopback, rendered its brand title, skipped Welcome, and kept Connect off.",
  );

  // Keep the first run free of prewritten settings. Give the probe its own
  // home, signed-out fake and conflicting host and provider values.
  await browser.close();
  browser = undefined;
  await stopServer();
  const workHome = NodePath.join(probe, "work");
  const codexHome = NodePath.join(probe, "profile");
  const receipt = NodePath.join(probe, "handshake.json");
  const settings = NodePath.join(workHome, "userdata", "settings.json");
  NodeFS.mkdirSync(NodePath.dirname(settings), { recursive: true, mode: 0o700 });
  NodeFS.mkdirSync(codexHome, { mode: 0o700 });
  const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
  const peer = NodePath.join(import.meta.dirname, "codex-handshake-fake.mjs");
  const command = [process.execPath, peer, receipt].map(quote).join(" ");
  NodeFS.writeFileSync(stub, `#!/bin/sh\nexec ${command} "$@"\n`, { mode: 0o700 });
  const disabled = ["claudeAgent", "cursor", "fx", "kiro", "muse", "pi", "opencode", "antigravity"];
  const providerInstances = {
    ...Object.fromEntries(disabled.map((driver) => [driver, { driver, enabled: false }])),
    codex: {
      driver: "codex",
      enabled: true,
      environment: [
        { name: "CODEX_INTERNAL_ORIGINATOR_OVERRIDE", value: "fixture", sensitive: false },
      ],
      config: { setupMode: "existing", enabled: true, binaryPath: stub, homePath: codexHome },
    },
  };
  NodeFS.writeFileSync(
    settings,
    JSON.stringify({ enableProviderUpdateChecks: false, providerInstances }),
    { mode: 0o600 },
  );
  launch(
    {
      PATH: env.PATH,
      SHELL: "/bin/sh",
      HOME: probe,
      TMPDIR: probe,
      XDG_CACHE_HOME: probe,
      XDG_CONFIG_HOME: probe,
      T3CODE_HOME: workHome,
      T3CODE_TELEMETRY_ENABLED: "false",
      CODEX_HOME: codexHome,
      CODEX_INTERNAL_ORIGINATOR_OVERRIDE: "host-fixture",
    },
    probe,
  );
  child.stdout.resume();
  child.stderr.resume();
  const deadline = Date.now() + 25_000;
  while (!NodeFS.existsSync(receipt) && child.exitCode === null && Date.now() < deadline) {
    await NodeTimersPromises.setTimeout(100);
  }
  NodeAssert.ok(NodeFS.existsSync(receipt), "Missing packaged Codex probe handshake");
  const observed = JSON.parse(NodeFS.readFileSync(receipt, "utf8"));
  NodeAssert.deepEqual(observed.methods, ["initialize", "initialized", "account/read"]);
  NodeAssert.equal(observed.originator, expectedName);
  NodeAssert.deepEqual(observed.clientInfo, {
    name: expectedName,
    title: expectedName,
    version: pinned,
  });
  console.log("Packaged Codex probe verified its client identity against a signed-out fixture.");

  verifyService = () => {
    // Reuse the validated extraction in the exact layout required by __work-stage.
    const app = NodePath.join(temp, "Fixture.app");
    const resources = NodePath.join(app, "Contents/Resources");
    NodeFS.mkdirSync(resources, { recursive: true, mode: 0o700 });
    const runtime = NodePath.join(resources, "work-runtime");
    NodeFS.renameSync(root, runtime);
    const proof = NodePath.resolve(
      import.meta.dirname,
      "../../apps/server/scripts/verify-work-service.mjs",
    );
    NodeChildProcess.execFileSync(process.execPath, [proof, mode], {
      cwd,
      stdio: "inherit",
      env: {
        HOME: home,
        PATH: env.PATH,
        TMPDIR: NodeOS.tmpdir(),
        GITHUB_ACTIONS: process.env.GITHUB_ACTIONS,
        ATUM_PROOF_HOST: process.env.ATUM_PROOF_HOST,
        ATUM_PROOF_V1_APP: app,
        ATUM_PROOF_V1_VERSION: pinned,
        ATUM_PROOF_V1_SHA256: digest,
      },
    });
  };
} finally {
  await browser?.close();
  await stopServer();
}
if (mode === "--disposable-archive") verifyService();
