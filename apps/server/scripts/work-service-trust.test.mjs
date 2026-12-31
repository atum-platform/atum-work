// Only the source overlay loads here. No launchctl, account, relay or provider.
import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeTest from "node:test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as References from "effect/References";
import "../../../scripts/atum-work/service-source.mjs";

const { Launcher, writeServiceState } = await import("../src/serviceLauncher.ts");
const { layerAuth } = await import("../src/atum/desktopPeer/testkit.ts");
const { EnvironmentAuth } = await import("../src/auth/EnvironmentAuth.ts");
const { makeDpopKey } = await import("../src/auth/dpop.testkit.ts");
const { workServiceLabel, workTrustFile, clearWorkTrust, stageWorkRuntime, runtimeDigest } =
  await import("../src/atum/workService.ts");

const version = "1.2.3";
const metadata = { deviceType: "desktop", ipAddress: "192.0.2.1" };
const mint = (auth, key) =>
  auth.issueConnectCredential({ proofKeyThumbprint: key, requireApproval: false });
const exchange = (auth, key, grant) =>
  auth.exchangeBootstrapCredentialForAccessToken(grant.credential, undefined, metadata, {
    proofKeyThumbprint: key,
  });
const pending = Effect.fn("WorkProof.pending")(function* (auth, key) {
  const grant = yield* mint(auth, key);
  NodeAssert.equal(
    (yield* exchange(auth, key, grant).pipe(Effect.as("unexpected grant"), Effect.flip))._tag,
    "ServerAuthConnectApprovalPendingError",
  );
  return grant;
});
const approve = Effect.fn("WorkProof.approve")(function* (auth, key) {
  const grant = yield* pending(auth, key);
  const request = (yield* auth.listPairingLinks()).find((item) => item.connectDeviceRequest);
  NodeAssert.ok(yield* auth.approveConnectDevice(request.id));
  return grant;
});

async function fixture(t) {
  const home = NodeFS.realpathSync(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "work-reconnect-")),
  );
  t.after(() => NodeFS.rmSync(home, { recursive: true, force: true }));
  const baseDir = NodePath.join(
    home,
    "Library/Application Support/Atum/WorkServices",
    "a".repeat(64),
  );
  const databasePath = NodePath.join(baseDir, "userdata/statev2.sqlite");
  const statePath = NodePath.join(baseDir, "runtime/service-state.json");
  NodeFS.mkdirSync(NodePath.join(baseDir, "runtime/launcher"), { recursive: true, mode: 0o700 });
  await writeServiceState(statePath, { protocol: 4, activeVersion: version });
  const restart = (task) => {
    const { activeVersion, update } = JSON.parse(NodeFS.readFileSync(statePath, "utf8"));
    const environment = {
      HOME: home,
      T3CODE_HOME: baseDir,
      T3_BOOT_SERVICE_UNIT: workServiceLabel(baseDir) + ".plist",
      T3_SERVICE_LAUNCHER_CONTEXT: JSON.stringify({
        protocol: 4,
        childVersion: activeVersion,
        update,
      }),
    };
    // oxlint-disable-next-line t3code/no-manual-effect-runtime-in-tests -- The archive overlay requires Node registerHooks and a fresh auth layer per restart.
    return Effect.runPromise(
      Effect.gen(function* () {
        return yield* task(yield* EnvironmentAuth);
      }).pipe(
        Effect.provide(layerAuth(null, { baseDir, databasePath })),
        Effect.provideService(HostProcess.Environment, environment),
        Effect.provideService(References.MinimumLogLevel, "Error"),
        Effect.provide(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer)),
      ),
    );
  };
  return { home, baseDir, databasePath, statePath, restart };
}

NodeTest.test(
  "reboot retains only approved proof keys, kills all old sessions and unspent grants",
  async (t) => {
    const { restart } = await fixture(t);
    const owner = makeDpopKey().thumbprint;
    const removed = makeDpopKey().thumbprint;
    const old = await restart((auth) =>
      Effect.gen(function* () {
        yield* exchange(auth, removed, yield* approve(auth, removed));
        const unspent = yield* mint(auth, removed);
        const approved = yield* approve(auth, owner);
        NodeAssert.ok(yield* auth.revokeConnectDevice(removed));
        // The owner’s approved but unspent request is hidden from listActive.
        const ordinary = yield* auth.createPairingLink();
        const main = yield* auth.issueSession();
        return { approved, ordinary, main, unspent };
      }),
    );
    await restart((auth) =>
      Effect.gen(function* () {
        NodeAssert.deepEqual(
          (yield* auth.listConnectDevices()).map((d) => d.proofKeyThumbprint),
          [owner],
        );
        NodeAssert.ok(
          !(yield* auth.listSessions()).some((s) => s.sessionId === old.main.sessionId),
        );
        yield* exchange(auth, owner, old.approved).pipe(Effect.as("unexpected grant"), Effect.flip);
        yield* exchange(auth, removed, old.unspent).pipe(
          Effect.as("unexpected grant"),
          Effect.flip,
        );
        yield* auth
          .exchangeBootstrapCredentialForAccessToken(old.ordinary.credential, undefined, metadata)
          .pipe(Effect.as("unexpected grant"), Effect.flip);
        const fresh = yield* mint(auth, owner);
        yield* exchange(auth, removed, fresh).pipe(Effect.as("unexpected grant"), Effect.flip);
        yield* exchange(auth, owner, fresh);
        yield* pending(auth, removed);
      }),
    );
    await restart((auth) =>
      Effect.gen(function* () {
        yield* exchange(auth, owner, yield* mint(auth, owner));
        yield* pending(auth, removed);
      }),
    );
  },
);

NodeTest.test(
  "an interrupted native rollback restores history without restoring revoked devices",
  async (t) => {
    const { home, baseDir, databasePath, statePath, restart } = await fixture(t);
    const owner = makeDpopKey().thumbprint;
    await restart((auth) => approve(auth, owner));
    const update = {
      id: NodeCrypto.randomUUID(),
      fromVersion: version,
      targetVersion: "1.2.4",
      status: "pending",
      dbPath: databasePath,
    };
    const backup = NodePath.join(baseDir, "runtime/db-backup", update.id);
    NodeFS.mkdirSync(backup, { recursive: true });
    NodeFS.copyFileSync(databasePath, NodePath.join(backup, "database"));
    await restart((auth) => auth.revokeConnectDevice(owner));
    // Leave a valid tag for a different device at the interruption point.
    await restart((auth) => approve(auth, makeDpopKey().thumbprint));
    NodeAssert.ok(NodeFS.existsSync(workTrustFile(baseDir)));
    const source = NodePath.join(home, "fake");
    NodeFS.mkdirSync(source);
    NodeFS.writeFileSync(NodePath.join(source, "t3"), "#!/bin/sh\nexec /bin/sleep 15\n", {
      mode: 0o700,
    });
    await stageWorkRuntime({
      baseDir,
      version,
      source,
      expected: await runtimeDigest(source),
      preflight: async () => {},
    });
    const state = { protocol: 4, activeVersion: version, update };
    await writeServiceState(statePath, state);
    NodeFS.writeFileSync(NodePath.join(backup, ".restore-pending"), "");
    NodeFS.truncateSync(databasePath, 2048);
    const launcher = new Launcher(baseDir, state, {
      environment: { HOME: home, PATH: "/usr/bin:/bin" },
      writeLog: () => {},
      onChildSpawn: (child) => child.once("spawn", () => void launcher.stop("SIGTERM")),
    });
    await launcher.run();
    NodeAssert.equal(
      JSON.parse(NodeFS.readFileSync(statePath, "utf8")).update.reason,
      "rollback-interrupted",
    );
    NodeAssert.ok(!NodeFS.existsSync(workTrustFile(baseDir)));
    const restored = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
    try {
      NodeAssert.equal(
        restored.prepare("SELECT proof_key_thumbprint FROM auth_connect_devices").get()
          ?.proof_key_thumbprint,
        owner,
      );
    } finally {
      restored.close();
    }
    await restart((auth) => pending(auth, owner));
  },
);

NodeTest.test("tampering while running blocks both outstanding and new proof grants", async (t) => {
  const { baseDir, restart } = await fixture(t);
  const key = makeDpopKey().thumbprint;
  await restart((auth) =>
    Effect.gen(function* () {
      yield* exchange(auth, key, yield* approve(auth, key));
      const fresh = yield* mint(auth, key);
      NodeFS.writeFileSync(workTrustFile(baseDir), "x".repeat(43));
      yield* exchange(auth, key, fresh).pipe(Effect.as("unexpected grant"), Effect.flip);
      yield* exchange(auth, key, yield* approve(auth, key));
      NodeFS.writeFileSync(workTrustFile(baseDir), "y".repeat(43));
      yield* pending(auth, key);
      NodeAssert.deepEqual(yield* auth.listConnectDevices(), []);
    }),
  );
  await restart((auth) => pending(auth, key));
});

NodeTest.test(
  "moving an intact profile to another account path cannot transfer trust",
  async (t) => {
    const original = await fixture(t);
    const other = await fixture(t);
    const key = makeDpopKey().thumbprint;
    await original.restart((auth) => approve(auth, key));
    NodeFS.rmSync(other.baseDir, { recursive: true });
    NodeFS.renameSync(original.baseDir, other.baseDir);
    await other.restart((auth) => pending(auth, key));
  },
);

for (const scenario of [
  "logout",
  "tamper",
  "downgrade",
  "replay",
  "replacement",
  "changed trust rows",
]) {
  NodeTest.test("requires approval after " + scenario, async (t) => {
    const { baseDir, statePath, databasePath, restart } = await fixture(t);
    const key = makeDpopKey().thumbprint;
    await restart((auth) => approve(auth, key));
    const file = workTrustFile(baseDir);
    if (scenario === "logout") clearWorkTrust(baseDir);
    if (scenario === "tamper") NodeFS.writeFileSync(file, "a".repeat(43));
    if (scenario === "downgrade")
      await writeServiceState(statePath, { protocol: 4, activeVersion: "1.2.2" });
    if (scenario === "replacement")
      await writeServiceState(statePath, { protocol: 4, activeVersion: version });
    if (scenario === "changed trust rows") {
      const db = new NodeSqlite.DatabaseSync(databasePath);
      try {
        db.prepare("UPDATE auth_connect_devices SET proof_key_thumbprint = ?").run(
          makeDpopKey().thumbprint,
        );
      } finally {
        db.close();
      }
    }
    if (scenario === "replay") {
      const old = NodeFS.readFileSync(file);
      const copy = NodeFS.readFileSync(databasePath);
      await restart((auth) => auth.revokeConnectDevice(key));
      NodeFS.writeFileSync(file, old, { mode: 0o600 });
      NodeFS.writeFileSync(databasePath, copy);
    }
    await restart((auth) =>
      Effect.gen(function* () {
        NodeAssert.deepEqual(yield* auth.listConnectDevices(), []);
        yield* pending(auth, key);
      }),
    );
  });
}

// No launchctl or installed agent. Exercise delayed bootout and already-unloaded jobs.
NodeTest.test("Mac repair waits for unload and rejects an unconfirmed stop", async (t) => {
  const { baseDir, restart } = await fixture(t);
  const { workLaunchdStep } = await import("../src/atum/workServiceInstall.ts");
  const { BootServiceCommandError } = await import("../src/cloud/bootService.ts");
  const lock = NodePath.join(baseDir, "userdata/server-owner.sqlite");
  const target = "gui/501/" + workServiceLabel(baseDir);
  const original = {
    step: "stopping the service",
    command: "launchctl",
    args: ["bootout", "--wait", target],
    optional: true,
  };
  const stop = (bootout, jobs, domain = 0) => {
    const runner = {
      run({ command, args }) {
        NodeAssert.equal(command, "launchctl");
        NodeAssert.ok(!args.includes("--wait"));
        const [op, id] = args;
        NodeAssert.ok(id === target || (op === "print" && id === "gui/501"));
        const code = op === "bootout" ? bootout : id === target ? jobs.shift() : domain;
        NodeAssert.ok(Number.isInteger(code));
        return Effect.succeed({ code });
      },
    };
    const step = workLaunchdStep(original, runner, lock, BootServiceCommandError);
    NodeAssert.ok(!step.optional);
    return restart(() => step.run);
  };
  await stop(36, [0, 113]);
  await stop(3, [113]);
  await NodeAssert.rejects(stop(64, [0]), { exitCode: 64 });
  await NodeAssert.rejects(stop(5, [113], 113), { exitCode: 113 });
  await NodeAssert.rejects(stop(0, [5]), { exitCode: 5 });
});
