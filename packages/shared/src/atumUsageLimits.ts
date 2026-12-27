import type { ServerProvider } from "@t3tools/contracts";

import { planUsageWindows, windowLimitsModel } from "./usageLimits.ts";

export function applicableUsageWindows(provider: ServerProvider | undefined, model?: string) {
  const windows = planUsageWindows(provider?.driver, provider?.usageLimits?.windows ?? []);
  // Claude's monthly spend cap covers extra usage when the account has plan windows.
  const hasClaudePlanWindows =
    provider?.driver === "claudeAgent" &&
    windows.some((window) => window.id === "five_hour" || window.id === "seven_day");
  const eligible = windows.filter(
    (window) => !(hasClaudePlanWindows && window.id === "monthly_spend"),
  );
  if (model === undefined) return eligible;
  const matching = eligible.filter(
    (window) =>
      (window.modelIds === undefined || window.modelIds.includes(model)) &&
      (window.providerIds === undefined || window.providerIds.includes(model.split("/")[0] ?? "")),
  );
  switch (provider?.driver) {
    case "claudeAgent":
      return matching.filter((window) => windowLimitsModel(window, model));
    case "antigravity": {
      // `agy usage` meters Gemini and Claude/GPT ("3p-") models in separate buckets.
      // A saved default is an alias of the model the instance advertises as its default.
      const slug = provider.models.find((entry) => entry.aliases?.includes(model))?.slug ?? model;
      const family = slug.match(/^(gemini|claude|gpt)-/)?.[1];
      return matching.filter((window) => {
        const pool = window.id.match(/^(gemini|claude|gpt|3p)-/)?.[1];
        return (
          pool === undefined ||
          family === undefined ||
          (pool === "gemini") === (family === "gemini")
        );
      });
    }
    case "opencode":
      return matching.filter(
        (window) => !window.id.startsWith("go_") || model.startsWith("opencode-go/"),
      );
    default:
      return matching;
  }
}

export function exhaustedUsageWindows(
  provider: ServerProvider | undefined,
  now: number,
  model?: string,
) {
  const exhausted = applicableUsageWindows(provider, model).filter(
    (window) =>
      (window.usedPercent ?? 0) >= 100 &&
      (!window.resetsAt ||
        !Number.isFinite(Date.parse(window.resetsAt)) ||
        Date.parse(window.resetsAt) > now),
  );
  if (model !== undefined && provider?.driver === "cursor") {
    const api = exhausted.find((window) => window.id === "apiPercentUsed");
    const auto = exhausted.find((window) => window.id === "autoPercentUsed");
    return api && (!/^(auto|default|grok|composer)/.test(model) || auto) ? [api] : [];
  }
  return exhausted;
}
