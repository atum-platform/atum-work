import type { EnvironmentId, OrchestrationV2ThreadShell } from "@t3tools/contracts";

import { threadKey } from "./entities.ts";
import {
  hiddenThreadKeys as upstreamHiddenThreadKeys,
  NO_HIDDEN_THREADS,
  type TagFilteredEnvironment as UpstreamTagFilteredEnvironment,
} from "./threadTagFilter.ts";

export * from "./threadTagFilter.ts";

type FilterableThread = Pick<
  OrchestrationV2ThreadShell,
  "id" | "lineage" | "tags" | "delegatedFrom"
> & { readonly hidden?: boolean | undefined };

export interface AtumTagFilteredEnvironment {
  readonly environmentId: EnvironmentId;
  readonly hiddenTags: ReadonlySet<string> | null;
  readonly threads: ReadonlyArray<FilterableThread>;
}

export function hiddenThreadKeys(
  environments: ReadonlyArray<AtumTagFilteredEnvironment>,
  alreadyHidden: ReadonlySet<string> = NO_HIDDEN_THREADS,
  loadedElsewhere: ReadonlySet<string> = NO_HIDDEN_THREADS,
  hidingAnywhere: boolean = environments.some((environment) => environment.hiddenTags !== null),
): ReadonlySet<string> {
  const upstream = upstreamHiddenThreadKeys(
    environments as ReadonlyArray<UpstreamTagFilteredEnvironment>,
    alreadyHidden,
    loadedElsewhere,
    hidingAnywhere,
  );
  let next: Set<string> | null = null;
  for (const { environmentId, threads } of environments) {
    for (const thread of threads) {
      if (thread.hidden === true) {
        const key = threadKey({ environmentId, threadId: thread.id });
        if (!upstream.has(key)) {
          next ??= new Set(upstream);
          next.add(key);
        }
      }
    }
  }
  return next ?? upstream;
}
