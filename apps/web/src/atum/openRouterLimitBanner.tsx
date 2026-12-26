import type { RunId } from "@t3tools/contracts";
import { mSource, msg } from "gt-react";
import { GaugeIcon } from "lucide-react";

import type { ComposerBannerStackItem } from "../components/chat/ComposerBannerStack";
import type { MessageResolver } from "../i18n/messages";

export function openRouterDailyLimitBannerItem(
  input: {
    readonly runId: RunId;
    readonly errorCode: string | null;
    readonly resetAt: string | null;
    readonly actions?: ComposerBannerStackItem["actions"];
  },
  resolve: MessageResolver = mSource,
): ComposerBannerStackItem | null {
  if (input.errorCode !== "openrouter_free_daily_limit" || !input.resetAt) return null;
  const time = new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(input.resetAt));
  return {
    id: `usage-limit-recovery:${input.runId}`,
    variant: "warning",
    group: "environment",
    icon: <GaugeIcon />,
    title: resolve(msg`You've used today's free OpenRouter requests. They reset at ${{ time }}.`),
    actions: input.actions,
  };
}
