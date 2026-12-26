import { msg } from "gt-react";

import {
  THREAD_DETAILS_ITEMS,
  type ThreadDetailsVisibility,
} from "../components/chat/threadDetailsItems";

type ThreadDetailsItem = (typeof THREAD_DETAILS_ITEMS)[number];

// Work's summary keeps every section that is not about code: no environment or worktree, scripts,
// branch, Git, changes or servers. It calls lineage "Models & helpers", as its section does.
const WORK_ITEM_IDS = new Set([
  "openIn",
  "automations",
  "lineage",
  "sideChats",
  "usage",
  "context",
]);

export const WORK_THREAD_DETAILS_ITEMS = THREAD_DETAILS_ITEMS.filter((item) =>
  WORK_ITEM_IDS.has(item.id),
).map((item) => (item.id === "lineage" ? { ...item, label: msg("Models & helpers") } : item));

export function isDefaultThreadDetailsVisibilityForItems(
  visibility: ThreadDetailsVisibility,
  items: ReadonlyArray<ThreadDetailsItem> = THREAD_DETAILS_ITEMS,
): boolean {
  return items.every((item) => visibility[item.id] === item.defaultVisible);
}
