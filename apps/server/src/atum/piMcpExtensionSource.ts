import { T3_CODE_BROWSER_TOOL_INSTRUCTIONS } from "@t3tools/provider-core/server/orchestrationInstructions";
import { workOrchestrationInstructions } from "@t3tools/shared/workInstructions";
import { workInstructionText } from "@t3tools/shared/workToolNames";

// packages/provider-pi does not export ./server/mcpExtensionSource; mirror AtumPiDriver.ts.
import { PI_T3_MCP_EXTENSION_SOURCE as UPSTREAM_PI_T3_MCP_EXTENSION_SOURCE } from "../../../../packages/provider-pi/src/server/mcpExtensionSource.ts";

export * from "../../../../packages/provider-pi/src/server/mcpExtensionSource.ts";

export const T3_AGENT_INSTRUCTIONS_ENV = "T3_AGENT_INSTRUCTIONS";
export const ATUM_WORK_NON_GIT_ENV = "ATUM_WORK_NON_GIT";

const replaceExact = (source: string, from: string, to: string): string => {
  const first = source.indexOf(from);
  if (first === -1 || source.indexOf(from, first + 1) !== -1) {
    throw new Error(`Expected exactly one Pi MCP extension anchor: ${JSON.stringify(from)}`);
  }
  return `${source.slice(0, first)}${to}${source.slice(first + from.length)}`;
};

const PATCHES: ReadonlyArray<readonly [from: string, to: string]> = [
  [
    "const URL_ENV =",
    `const AGENT_INSTRUCTIONS = process.env[${JSON.stringify(T3_AGENT_INSTRUCTIONS_ENV)}] ?? "";\nconst URL_ENV =`,
  ],
  [
    "const ORCHESTRATION_INSTRUCTIONS =",
    `const WORK_BROWSER_INSTRUCTIONS = ${JSON.stringify(workInstructionText(T3_CODE_BROWSER_TOOL_INSTRUCTIONS.trim()))};\nconst WORK_NON_GIT_ENV = ${JSON.stringify(ATUM_WORK_NON_GIT_ENV)};\nconst ORCHESTRATION_INSTRUCTIONS =`,
  ],
  [
    "const PULL_REQUEST_LINKING_INSTRUCTIONS =",
    `const WORK_ORCHESTRATION_INSTRUCTIONS = ${JSON.stringify(workOrchestrationInstructions().trim())};\nconst WORK_NON_GIT_ORCHESTRATION_INSTRUCTIONS = ${JSON.stringify(workOrchestrationInstructions({ isGitWorkspace: false }).trim())};\nconst PULL_REQUEST_LINKING_INSTRUCTIONS =`,
  ],
  [
    '"t3-code MCP unavailable: T3_MCP_URL or T3_MCP_BEARER_TOKEN is missing."',
    '"Work tools are unavailable because the MCP connection is missing."',
  ],
  [
    '  const ALIAS_PREFIX = "mcp__t3_code__";',
    '  const workPresentation = endpoint.replace(/[?#].*$/, "").endsWith("/mcp/agent");\n  const serverName = workPresentation ? "atum-work" : "t3-code";\n  const publicPrefix = "mcp__" + serverName + "__";\n  const ALIAS_PREFIX = "mcp__" + serverName.replaceAll("-", "_") + "__";',
  ],
  [
    '    registered.has("mcp__t3-code__" + name) &&\n    (isDeferred(name) || active.includes("mcp__t3-code__" + name));',
    "    registered.has(publicPrefix + name) &&\n    (isDeferred(name) || active.includes(publicPrefix + name));",
  ],
  [
    'const prefixes = supportsExposure ? ["mcp__t3-code__", ALIAS_PREFIX] : ["mcp__t3-code__"];',
    "const prefixes = supportsExposure ? [publicPrefix, ALIAS_PREFIX] : [publicPrefix];",
  ],
  [
    'text: "MCP tool t3-code/" + name + " returned an error"',
    'text: "MCP tool " + serverName + "/" + name + " returned an error"',
  ],
  ['details: { server: "t3-code", tool: name },', "details: { server: serverName, tool: name },"],
  [
    'catalog.map((tool) => "mcp__t3-code__" + tool.name)',
    "catalog.map((tool) => publicPrefix + tool.name)",
  ],
  [
    'ctx.ui.notify(`t3-code MCP unavailable: ${message}`, "warning");',
    'ctx.ui.notify(`Work tools are unavailable: ${message}`, "warning");',
  ],
  [
    '    const orchestration = pi.getActiveTools().includes("subagent") ? ORCHESTRATION_INSTRUCTIONS : DELEGATE_ONLY_INSTRUCTIONS;\n    const instructions = orchestration + "\\n\\n" + PULL_REQUEST_LINKING_INSTRUCTIONS + (env(BROWSER_TOOLS_ENV) === "1" ? "\\n\\n" + BROWSER_INSTRUCTIONS : "");',
    `    const isNonGitWork = workPresentation && env(WORK_NON_GIT_ENV) === "1";
    const legacyOrchestration = pi.getActiveTools().includes("subagent")
      ? ORCHESTRATION_INSTRUCTIONS
      : DELEGATE_ONLY_INSTRUCTIONS;
    const orchestrationInstructions = workPresentation
      ? (isNonGitWork ? WORK_NON_GIT_ORCHESTRATION_INSTRUCTIONS : WORK_ORCHESTRATION_INSTRUCTIONS)
      : legacyOrchestration;
    const instructions = [
      orchestrationInstructions,
      isNonGitWork ? "" : PULL_REQUEST_LINKING_INSTRUCTIONS,
      env(BROWSER_TOOLS_ENV) === "1" ? (workPresentation ? WORK_BROWSER_INSTRUCTIONS : BROWSER_INSTRUCTIONS) : "",
      AGENT_INSTRUCTIONS,
    ].filter(Boolean).join("\\n\\n");`,
  ],
  [
    "sections.t3_code_orchestration = instructions;",
    'sections[workPresentation ? "atum_work_orchestration" : "t3_code_orchestration"] = instructions;',
  ],
];

export const PI_T3_MCP_EXTENSION_SOURCE = PATCHES.reduce(
  (source, [from, to]) => replaceExact(source, from, to),
  UPSTREAM_PI_T3_MCP_EXTENSION_SOURCE,
);
