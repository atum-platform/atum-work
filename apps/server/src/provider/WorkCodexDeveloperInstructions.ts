import type { AgentFeedbackMode } from "@t3tools/contracts";
import type { ProviderAdapterRuntimePolicy } from "@t3tools/provider-core/server/ProviderAdapter";
import {
  T3_CODE_BROWSER_TOOL_INSTRUCTIONS,
  T3_CODE_DEVICE_TOOL_INSTRUCTIONS,
  t3CodeOrchestrationSections,
} from "@t3tools/provider-core/server/orchestrationInstructions";
import {
  buildAtumRuntimeInstructions,
  isNonGitWorkWorkspace,
  workOrchestrationSections,
} from "@t3tools/shared/workInstructions";
import { workInstructionText } from "@t3tools/shared/workToolNames";
import type { V2TurnStartParams__AdditionalContextEntry } from "effect-codex-app-server/schema";

import {
  buildCodexAdditionalContext,
  CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
  type T3CodeToolAvailability,
} from "./CodexDeveloperInstructions.ts";

export { CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES, type T3CodeToolAvailability };

export interface AtumCodexRuntimeInfo {
  readonly agentFeedback?: AgentFeedbackMode;
  readonly workPresentation?: boolean | undefined;
  readonly model: string;
  readonly agentInstructions?: string | undefined;
  readonly modelName?: string | undefined;
  readonly reasoningEffort?: string | undefined;
  readonly runtimePolicy?:
    | (Pick<ProviderAdapterRuntimePolicy, "workspace"> & {
        readonly isGitRepository?: boolean | undefined;
      })
    | undefined;
}

const normalizeAvailability = (
  availability: boolean | T3CodeToolAvailability,
): T3CodeToolAvailability =>
  typeof availability === "boolean" ? { browser: availability, device: false } : availability;

const toolInstructions = (tools: T3CodeToolAvailability): string =>
  [
    tools.browser ? T3_CODE_BROWSER_TOOL_INSTRUCTIONS : "",
    tools.device ? T3_CODE_DEVICE_TOOL_INSTRUCTIONS : "",
  ]
    .filter(Boolean)
    .join("\n\n");

export function buildAtumCodexAdditionalContext(
  runtime: AtumCodexRuntimeInfo,
  toolsAvailable: boolean | T3CodeToolAvailability = true,
): Record<string, V2TurnStartParams__AdditionalContextEntry> {
  if (!runtime.workPresentation && !runtime.agentInstructions) {
    return buildCodexAdditionalContext(runtime, toolsAvailable);
  }
  const availability = normalizeAvailability(toolsAvailable);
  const present = (text: string) => (runtime.workPresentation ? workInstructionText(text) : text);
  const tools = present(toolInstructions(availability));
  const prefix = runtime.workPresentation ? "atum_work" : "t3_code";
  const isGitWorkspace = !isNonGitWorkWorkspace(runtime.workPresentation, runtime.runtimePolicy);
  const orchestrationSections = runtime.workPresentation
    ? workOrchestrationSections({ isGitWorkspace })
    : t3CodeOrchestrationSections(availability.nativeSubagents, {
        themeRouting: true,
        widgetRouting: availability.homeWidgets === true,
      });
  return {
    ...Object.fromEntries(
      orchestrationSections.map((section, index) => [
        `${prefix}_orchestration_${String(index + 1).padStart(2, "0")}`,
        { kind: "application" as const, value: section },
      ]),
    ),
    ...(runtime.agentInstructions
      ? {
          [runtime.workPresentation ? "atum_agent_instructions" : "t3_agent_instructions"]: {
            kind: "application" as const,
            value: runtime.agentInstructions,
          },
        }
      : {}),
    [`${prefix}_runtime`]: {
      kind: "application",
      value: buildAtumRuntimeInstructions({
        harness: "Codex",
        workPresentation: runtime.workPresentation,
        model: runtime.model,
        modelName: runtime.modelName,
        reasoningEffort: runtime.reasoningEffort,
        pullRequestLinking: isGitWorkspace,
      }),
    },
    ...(tools ? { [`${prefix}_tools`]: { kind: "application", value: tools } } : {}),
  };
}
