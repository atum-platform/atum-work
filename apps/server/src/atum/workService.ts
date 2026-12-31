// oxlint-disable effecttsgo/node-builtin-import -- Also used by the standalone archive installer before the Effect CLI starts.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSea from "node:sea";

import {
  decodeServiceLauncherContext,
  SERVICE_LAUNCHER_CONTEXT_ENV,
  isExactServiceVersion,
  parseServiceState,
  SERVICE_STATE_FILE,
  SERVICE_UNIT_ENV,
} from "../cloud/serviceProtocol.ts";

const prefix = "com.atum.work.service.";
const digest = /^[a-f0-9]{64}$/u;

// The account/profile key is opaque. Include the absolute home so even a disposable copy cannot address the original job.
export function workServiceLabel(baseDir: string | undefined) {
  return (
    prefix +
    NodeCrypto.createHash("sha256")
      .update(baseDir ?? "")
      .digest("hex")
  );
}

export function assertWorkHome(baseDir: string, env: NodeJS.ProcessEnv = process.env) {
  const home = env.HOME;
  if (
    !home ||
    !NodePath.isAbsolute(home) ||
    !digest.test(NodePath.basename(baseDir)) ||
    baseDir !==
      NodePath.join(
        home,
        "Library/Application Support/Atum/WorkServices",
        NodePath.basename(baseDir),
      ) ||
    env.T3CODE_HOME !== baseDir ||
    NodeFS.realpathSync(baseDir) !== baseDir ||
    env.ATUM_COMPANY_MODE ||
    env.VITE_DEV_SERVER_URL
  )
    throw new Error("work-service-home");
  for (const dir of [
    baseDir,
    ...["runtime", "runtime/versions", "runtime/launcher", "userdata", "userdata/secrets"].map(
      (name) => NodePath.join(baseDir, name),
    ),
  ]) {
    const stat = NodeFS.lstatSync(dir, { throwIfNoEntry: false });
    if (
      stat &&
      (!stat.isDirectory() ||
        stat.uid !== process.getuid?.() ||
        stat.mode & (dir === baseDir ? 0o077 : 0o022))
    )
      throw new Error("work-service-directory");
  }
}

export function isWorkService(baseDir: string, env: NodeJS.ProcessEnv) {
  const unit = env[SERVICE_UNIT_ENV];
  if (!unit?.startsWith(prefix)) {
    if (baseDir.includes("/Library/Application Support/Atum/WorkServices/"))
      throw new Error("work-service-unmanaged");
    return false;
  }
  assertWorkHome(baseDir, env);
  if (unit !== workServiceLabel(baseDir) + ".plist") throw new Error("work-service-profile");
  return true;
}

// Service state is replaced atomically on installation and each update transition.
// Never infer a Work selection from the newest cached binary or a legacy state file.
export function workSelection(baseDir: string) {
  const path = NodePath.join(baseDir, "runtime", SERVICE_STATE_FILE);
  const stat = NodeFS.lstatSync(path, { bigint: true });
  if (
    !stat.isFile() ||
    stat.nlink !== 1n ||
    Number(stat.uid) !== process.getuid?.() ||
    (stat.mode & 0o022n) !== 0n
  )
    throw new Error("work-service-state-path");
  const raw = NodeFS.readFileSync(path, "utf8");
  const state = parseServiceState(raw);
  const update = state?.update;
  if (
    !state ||
    JSON.parse(raw).protocol !== 4 ||
    (update && !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(update.id)) ||
    (update?.status === "pending" &&
      update.dbPath !== NodePath.join(baseDir, "userdata/statev2.sqlite"))
  )
    throw new Error("work-service-state");
  return {
    state,
    identity: JSON.stringify([baseDir, String(stat.ino), String(stat.ctimeNs), raw]),
  };
}

export function workReconnectIdentity(baseDir: string, env: NodeJS.ProcessEnv) {
  const context = decodeServiceLauncherContext(env[SERVICE_LAUNCHER_CONTEXT_ENV] ?? "");
  const { state, identity } = workSelection(baseDir);
  if (
    !context ||
    context.protocol !== 4 ||
    state.activeVersion !== context.childVersion ||
    state.update?.status === "pending"
  )
    return undefined;
  if (context.update?.status === "pending") {
    // The IPC context is immutable after this child commits its trial.
    if (state.update?.status !== "committed" || state.update.id !== context.update.id)
      return undefined;
  } else if (JSON.stringify(context.update) !== JSON.stringify(state.update)) return undefined;
  return identity;
}

// The native uninstaller removes this directory. This tag contains no device keys.
export const workTrustFile = (baseDir: string) =>
  NodePath.join(baseDir, "runtime/launcher/.connect-trust");

export function readWorkTrust(baseDir: string) {
  const file = workTrustFile(baseDir);
  const stat = NodeFS.lstatSync(file, { throwIfNoEntry: false });
  if (
    !stat?.isFile() ||
    stat.uid !== process.getuid?.() ||
    stat.nlink !== 1 ||
    stat.size !== 43 ||
    stat.mode & 0o077
  )
    return undefined;
  return NodeFS.readFileSync(file, "utf8");
}

export function clearWorkTrust(baseDir: string) {
  const file = workTrustFile(baseDir);
  NodeFS.rmSync(file, { force: true });
  const dir = NodePath.dirname(file);
  if (!NodeFS.existsSync(dir)) return;
  const fd = NodeFS.openSync(dir, "r");
  try {
    NodeFS.fsyncSync(fd);
  } finally {
    NodeFS.closeSync(fd);
  }
}

export function writeWorkTrust(baseDir: string, tag: string) {
  NodeFS.writeFileSync(workTrustFile(baseDir), tag, { mode: 0o600, flag: "wx", flush: true });
}

export const mainSubject = (baseDir: string) => workServiceLabel(baseDir) + ".main";
export const isMainSubject = (subject: string) => subject.startsWith(prefix);

// The running server checks staged updates too. Yield to its RPC listener on every file read.
// Traverse in order so we hash the same bytes as the installer with one reusable buffer.
export async function runtimeDigest(root: string) {
  const hash = NodeCrypto.createHash("sha256");
  const chunk = Buffer.allocUnsafe(1024 * 1024);
  async function visit(dir: string) {
    for (const name of (await NodeFS.promises.readdir(dir)).sort()) {
      const file = NodePath.join(dir, name);
      const relative = NodePath.relative(root, file);
      const stat = await NodeFS.promises.lstat(file);
      if (relative === ".install-complete" || relative === ".atum-sha256") {
        if (!stat.isFile()) throw new Error("work-service-marker");
        continue;
      }
      if (stat.isDirectory()) await visit(file);
      else if (stat.isFile()) {
        hash.update(JSON.stringify([relative, stat.mode & 0o111, stat.size]));
        const fd = await NodeFS.promises.open(file, "r");
        try {
          for (;;) {
            const { bytesRead } = await fd.read(chunk);
            if (!bytesRead) break;
            hash.update(chunk.subarray(0, bytesRead));
          }
        } finally {
          await fd.close();
        }
      } else throw new Error("work-service-runtime-link");
    }
  }
  await visit(root);
  return hash.digest("hex");
}

function runtimeDir(baseDir: string, version: string) {
  if (!isExactServiceVersion(version) || !/^\d+\.\d+\.\d+$/.test(version))
    throw new Error("work-service-version");
  return NodePath.join(baseDir, "runtime", "versions", version);
}

export async function verifyWorkRuntime(baseDir: string, version: string, expected?: string) {
  const root = runtimeDir(baseDir, version);
  if (NodeFS.realpathSync(root) !== root) throw new Error("work-service-runtime-path");
  for (const name of ["t3", ".atum-sha256", ".install-complete"]) {
    if (!NodeFS.lstatSync(NodePath.join(root, name)).isFile())
      throw new Error("work-service-entry");
  }
  const recorded = NodeFS.readFileSync(NodePath.join(root, ".atum-sha256"), "utf8").trim();
  if (
    !digest.test(recorded) ||
    (expected !== undefined && expected !== recorded) ||
    NodeFS.readFileSync(NodePath.join(root, ".install-complete"), "utf8").trim() !== version ||
    (await runtimeDigest(root)) !== recorded
  )
    throw new Error("work-service-integrity");
}

export function bundledWorkRuntime(version: string) {
  const { ATUM_WORK_RUNTIME_SHA256: expected, ATUM_WORK_RUNTIME_VERSION: pin } = process.env;
  const source = NodePath.dirname(process.execPath);
  if (
    !NodeSea.isSea() ||
    !source.endsWith(".app/Contents/Resources/work-runtime") ||
    NodePath.basename(process.execPath) !== "t3" ||
    NodeFS.realpathSync(process.execPath) !== process.execPath ||
    !expected ||
    !digest.test(expected) ||
    pin !== version
  )
    throw new Error("work-service-bundle");
  return { source, expected };
}

export async function stageWorkRuntime(input: {
  baseDir: string;
  version: string;
  source: string;
  expected: string;
  preflight: (entry: string) => Promise<void>;
}) {
  const { baseDir, version, source, expected, preflight } = input;
  const root = runtimeDir(baseDir, version);
  if (NodeFS.existsSync(root)) {
    await verifyWorkRuntime(baseDir, version, expected);
    return preflight(NodePath.join(root, "t3"));
  }
  if (
    !digest.test(expected) ||
    NodeFS.realpathSync(source) !== source ||
    !NodeFS.lstatSync(NodePath.join(source, "t3")).isFile() ||
    (await runtimeDigest(source)) !== expected
  )
    throw new Error("work-service-bundle-integrity");
  const parent = NodePath.dirname(root);
  NodeFS.mkdirSync(parent, { recursive: true, mode: 0o700 });
  const dir = NodeFS.mkdtempSync(NodePath.join(parent, ".staging-"));
  try {
    NodeFS.cpSync(source, dir, { recursive: true, mode: NodeFS.constants.COPYFILE_FICLONE });
    NodeFS.chmodSync(dir, 0o700);
    if ((await runtimeDigest(dir)) !== expected) throw new Error("work-service-copy-integrity");
    await preflight(NodePath.join(dir, "t3"));
    NodeFS.writeFileSync(NodePath.join(dir, ".atum-sha256"), expected + "\n", {
      flag: "wx",
      mode: 0o600,
    });
    NodeFS.writeFileSync(NodePath.join(dir, ".install-complete"), version + "\n", {
      flag: "wx",
      mode: 0o600,
    });
    NodeFS.renameSync(dir, root);
  } finally {
    NodeFS.rmSync(dir, { force: true, recursive: true });
  }
}

// Only the launcher can switch versions. A repair must never bypass trial/restore.
export function assertRepairVersion(baseDir: string, version: string) {
  const file = NodePath.join(baseDir, "runtime", SERVICE_STATE_FILE);
  if (!NodeFS.existsSync(file)) return;
  const { state } = workSelection(baseDir);
  if (state.update?.status === "pending" || state.activeVersion !== version)
    throw new Error("work-service-trial-required");
}
