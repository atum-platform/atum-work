// @effect-diagnostics nodeBuiltinImport:off -- Uses createRequire so BetterOffice native/ESM packages resolve cleanly in both dev and packaged single-executable t3 runtimes.
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

export interface BetterOfficeToolDescriptor {
  readonly name: string;
  readonly description?: string | undefined;
  readonly inputSchema: Record<string, unknown>;
  readonly annotations?: {
    readonly title?: string | undefined;
    readonly readOnlyHint?: boolean | undefined;
    readonly destructiveHint?: boolean | undefined;
    readonly idempotentHint?: boolean | undefined;
    readonly openWorldHint?: boolean | undefined;
  };
}

export interface BetterOfficeToolContentBlock {
  readonly type: string;
  readonly text?: string | undefined;
  readonly data?: string | undefined;
  readonly mimeType?: string | undefined;
}

export interface BetterOfficeToolCallResult {
  readonly content: ReadonlyArray<BetterOfficeToolContentBlock>;
  readonly isError?: boolean | undefined;
}

export interface BetterOfficeMcpClientLike {
  connect(transport: unknown): Promise<void>;
  listTools(): Promise<{ readonly tools: ReadonlyArray<BetterOfficeToolDescriptor> }>;
  callTool(input: {
    readonly name: string;
    readonly arguments?: Record<string, unknown> | undefined;
  }): Promise<BetterOfficeToolCallResult>;
  close(): Promise<void>;
}

export interface BetterOfficeMcpServerLike {
  connect(transport: unknown): Promise<void>;
  close(): Promise<void>;
}

export interface BetterOfficeMcpRuntime {
  readonly createOfficeMcpServer: (options: {
    readonly root: string;
    readonly renderer?: unknown;
    readonly readOnly?: boolean;
    readonly formats?: ReadonlyArray<"docx" | "xlsx" | "pptx">;
    readonly tools?: ReadonlyArray<string>;
    readonly maxEdits?: number;
  }) => Promise<BetterOfficeMcpServerLike>;
  readonly renderDocxPage: unknown;
  readonly createLinkedInMemoryTransports: () => readonly [unknown, unknown];
  readonly createClient: (info: {
    readonly name: string;
    readonly version: string;
  }) => BetterOfficeMcpClientLike;
}

let cachedRuntime: BetterOfficeMcpRuntime | null = null;

function resolveAgentsRequire(): { readonly rootReq: NodeRequire; readonly mcpEntryPath: string } {
  const candidates: Array<string> = [
    import.meta.url,
    NodePath.join(NodePath.dirname(process.execPath), "package.json"),
    NodePath.join(process.cwd(), "package.json"),
  ];
  let lastError: unknown;
  for (const base of candidates) {
    try {
      const rootReq = NodeModule.createRequire(base);
      const mcpEntryPath = rootReq.resolve("@betteroffice/agents/mcp");
      return { rootReq, mcpEntryPath };
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(
    `Could not locate @betteroffice/agents runtime package: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
  );
}

/**
 * Loads `@betteroffice/agents@0.4.0` and its bundled `@modelcontextprotocol/sdk` in-process via
 * `createRequire` (supported by Node 24's `--require-module` in both dev and SEA builds, without
 * requiring `@napi-rs/canvas`).
 */
export function loadBetterOfficeMcpRuntime(): BetterOfficeMcpRuntime {
  if (cachedRuntime !== null) return cachedRuntime;
  const { rootReq, mcpEntryPath } = resolveAgentsRequire();
  const agentsReq = NodeModule.createRequire(mcpEntryPath);
  const mcpMod = rootReq("@betteroffice/agents/mcp") as {
    readonly createOfficeMcpServer: BetterOfficeMcpRuntime["createOfficeMcpServer"];
  };
  const renderMod = rootReq("@betteroffice/agents/render") as {
    readonly renderDocxPage: unknown;
  };
  const inMemoryMod = agentsReq("@modelcontextprotocol/sdk/inMemory.js") as {
    readonly InMemoryTransport: {
      createLinkedPair(): readonly [unknown, unknown];
    };
  };
  const clientMod = agentsReq("@modelcontextprotocol/sdk/client/index.js") as {
    readonly Client: new (info: {
      readonly name: string;
      readonly version: string;
    }) => BetterOfficeMcpClientLike;
  };

  cachedRuntime = {
    createOfficeMcpServer: mcpMod.createOfficeMcpServer,
    renderDocxPage: renderMod.renderDocxPage,
    createLinkedInMemoryTransports: () => inMemoryMod.InMemoryTransport.createLinkedPair(),
    createClient: (info) => new clientMod.Client(info),
  };
  return cachedRuntime;
}
