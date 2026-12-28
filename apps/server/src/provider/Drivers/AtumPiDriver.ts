// oxlint-disable effecttsgo/node-builtin-import -- Pure synchronous SHA-256 hashing avoids redundant disk writes on every Pi session open.
import * as NodeCrypto from "node:crypto";
import type { AnyProviderDriver } from "@t3tools/provider-core/server/driver";
import type { McpProviderSessionConfig } from "@t3tools/provider-core/server/mcpSession";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { PiDriver } from "@t3tools/provider-pi/server/driver";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  isNonGitWorkWorkspace,
  prependAppContext,
  type ProviderAdapterAppContextEntry,
} from "@t3tools/shared/workInstructions";
import { readAtumMcpSessionMeta } from "@t3tools/shared/workMcpSession";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Redacted from "effect/Redacted";

import {
  ATUM_WORK_NON_GIT_ENV,
  PI_T3_MCP_EXTENSION_FILENAME,
  PI_T3_MCP_EXTENSION_SOURCE as ATUM_PI_T3_MCP_EXTENSION_SOURCE,
  T3_AGENT_INSTRUCTIONS_ENV,
} from "../../atum/piMcpExtensionSource.ts";

const sha256Hex = (text: string): string =>
  NodeCrypto.createHash("sha256").update(text, "utf8").digest("hex");

const ATUM_PI_EXTENSION_HASH = sha256Hex(ATUM_PI_T3_MCP_EXTENSION_SOURCE);

/**
 * Computes Atum's Pi environment overlay (`T3_AGENT_INSTRUCTIONS`, `ATUM_WORK_NON_GIT`) for a
 * Pi session open call while stripping stale inherited values.
 */
export function computeAtumPiSessionEnv(input: {
  readonly baseEnv?: Readonly<Record<string, Redacted.Redacted<string>>> | undefined;
  readonly mcpSession: McpProviderSessionConfig | undefined;
  readonly runtimePolicy:
    | (Partial<Pick<ProviderAdapter.ProviderAdapterRuntimePolicy, "workspace">> & {
        readonly isGitRepository?: boolean | undefined;
      })
    | undefined;
}): Record<string, Redacted.Redacted<string>> {
  const next: Record<string, Redacted.Redacted<string>> = { ...input.baseEnv };
  delete next[T3_AGENT_INSTRUCTIONS_ENV];
  delete next[ATUM_WORK_NON_GIT_ENV];
  if (input.mcpSession !== undefined) {
    const meta = readAtumMcpSessionMeta(input.mcpSession);
    next[T3_AGENT_INSTRUCTIONS_ENV] = Redacted.make(meta.agentInstructions ?? "");
    if (isNonGitWorkWorkspace(meta.workPresentation, input.runtimePolicy)) {
      next[ATUM_WORK_NON_GIT_ENV] = Redacted.make("1");
    }
  }
  return next;
}

export const wrapFileSystemForAtumPiExtension = (
  fs: FileSystem.FileSystem,
): FileSystem.FileSystem => {
  const isTargetExtensionFile = (filePath: string) =>
    filePath.endsWith(`/${PI_T3_MCP_EXTENSION_FILENAME}`) ||
    filePath.endsWith(`\\${PI_T3_MCP_EXTENSION_FILENAME}`);

  // Track paths verified/written with our exact extension hash to skip redundant disk writes (S5).
  const verifiedExtensionPaths = new Map<string, string>();

  return {
    ...fs,
    readFileString: ((filePath: string, encoding?: string) =>
      isTargetExtensionFile(filePath)
        ? fs.readFileString(filePath, encoding).pipe(
            Effect.map((content) => {
              if (sha256Hex(content) === ATUM_PI_EXTENSION_HASH) {
                verifiedExtensionPaths.set(filePath, ATUM_PI_EXTENSION_HASH);
                return content;
              }
              verifiedExtensionPaths.delete(filePath);
              return "";
            }),
          )
        : fs.readFileString(filePath, encoding)) as FileSystem.FileSystem["readFileString"],
    writeFileString: ((filePath: string, data: string, options?: unknown) =>
      isTargetExtensionFile(filePath)
        ? Effect.gen(function* () {
            if (verifiedExtensionPaths.get(filePath) === ATUM_PI_EXTENSION_HASH) {
              return;
            }
            const existing = yield* fs
              .readFileString(filePath)
              .pipe(Effect.orElseSucceed(() => undefined));
            if (existing !== undefined && sha256Hex(existing) === ATUM_PI_EXTENSION_HASH) {
              verifiedExtensionPaths.set(filePath, ATUM_PI_EXTENSION_HASH);
              return;
            }
            yield* fs.writeFileString(
              filePath,
              ATUM_PI_T3_MCP_EXTENSION_SOURCE,
              options as Parameters<FileSystem.FileSystem["writeFileString"]>[2],
            );
            verifiedExtensionPaths.set(filePath, ATUM_PI_EXTENSION_HASH);
          })
        : fs.writeFileString(
            filePath,
            data,
            options as Parameters<FileSystem.FileSystem["writeFileString"]>[2],
          )) as FileSystem.FileSystem["writeFileString"],
  };
};

const prependWorkAppContextToTurnInput = <
  T extends {
    readonly message: ProviderAdapter.ProviderAdapterTurnMessage;
    readonly appContext?: ReadonlyArray<ProviderAdapterAppContextEntry> | undefined;
  },
>(
  input: T,
): T => {
  if (
    input.appContext === undefined ||
    input.appContext.length === 0 ||
    input.message.text.trimStart().startsWith("/")
  ) {
    return input;
  }
  const text = prependAppContext(input.message.text, input.appContext, {
    rawText: input.message.text,
  });
  return {
    ...input,
    message: { ...input.message, text },
    appContext: undefined,
  };
};

/** Wraps Pi's adapter with hash-gated Work MCP extension writes, env injection, and appContext. */
export const wrapPiAdapterForAtum = (
  adapter: ProviderAdapter.ProviderAdapter["Service"],
  deps: {
    readonly mcpSessions: McpProviderSessions.McpProviderSessions["Service"];
    readonly fileSystem: FileSystem.FileSystem;
  },
): ProviderAdapter.ProviderAdapter["Service"] => ({
  ...adapter,
  openSession: Effect.fn("AtumPiDriver.openSession")(function* (input) {
    const mcpSession = yield* deps.mcpSessions.read(input.threadId);
    const envOverlay = computeAtumPiSessionEnv({
      baseEnv: input.runtimePolicy.environment,
      mcpSession,
      runtimePolicy: input.runtimePolicy,
    });
    const wrappedFs = wrapFileSystemForAtumPiExtension(deps.fileSystem);
    const session = yield* adapter
      .openSession({
        ...input,
        runtimePolicy: {
          ...input.runtimePolicy,
          environment: envOverlay,
        },
      })
      .pipe(Effect.provideService(FileSystem.FileSystem, wrappedFs));
    return {
      ...session,
      startTurn: (turnInput) => session.startTurn(prependWorkAppContextToTurnInput(turnInput)),
      steerTurn: (steerInput) => session.steerTurn(prependWorkAppContextToTurnInput(steerInput)),
    };
  }),
});

export const AtumPiDriver = {
  ...PiDriver,
  create: Effect.fn("AtumPiDriver.create")(function* (
    input: Parameters<typeof PiDriver.create>[0],
  ) {
    const hostEnv = yield* HostProcess.Environment;
    const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
    const fileSystem = yield* FileSystem.FileSystem;
    const sanitizedHostEnv: NodeJS.ProcessEnv = { ...hostEnv };
    delete sanitizedHostEnv[T3_AGENT_INSTRUCTIONS_ENV];
    delete sanitizedHostEnv[ATUM_WORK_NON_GIT_ENV];

    const sanitizedEnvironment = input.environment.filter(
      ({ name }) => name !== T3_AGENT_INSTRUCTIONS_ENV && name !== ATUM_WORK_NON_GIT_ENV,
    );
    const base = yield* PiDriver.create({
      ...input,
      environment: sanitizedEnvironment,
    }).pipe(
      Effect.provideService(HostProcess.Environment, sanitizedHostEnv),
      Effect.provideService(FileSystem.FileSystem, wrapFileSystemForAtumPiExtension(fileSystem)),
    );

    return {
      ...base,
      orchestrationAdapter: wrapPiAdapterForAtum(base.orchestrationAdapter, {
        mcpSessions,
        fileSystem,
      }),
    };
  }),
};

/**
 * Replaces the stock Pi driver slot in `BUILT_IN_DRIVERS` during server startup so upstream
 * `packages/provider-pi/src/server/*` stays byte-identical to `v0.1.17`.
 */
export function installAtumPiDriver<Env>(drivers: ReadonlyArray<AnyProviderDriver<Env>>): void {
  const mutable = drivers as Array<AnyProviderDriver<Env>>;
  const index = mutable.findIndex((driver) => (driver as unknown) === (PiDriver as unknown));
  if (index !== -1) {
    mutable[index] = AtumPiDriver as unknown as AnyProviderDriver<Env>;
  }
}
