import type {
  ModelSelection,
  OrchestrationV2AppThread,
  ProviderInstanceId,
  ServerSettings,
} from "@t3tools/contracts";
import type { AtumWorkSettings } from "@t3tools/shared/workSettings";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as SqlClient from "effect/sql/SqlClient";

import {
  selectProviderFallback,
  workFallbackOrder,
  type ProviderFallbackDecision,
} from "../orchestration-v2/ProviderFallback.ts";
import type * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import { isCompanyAllowedInstance } from "./company/companyLaunchGuard.ts";
import type { CompanyModeActive } from "./company/companyMode.ts";
import { getProviderQuotaFailure } from "./providerQuotaQuery.ts";

/**
 * Pure helper extracted from `Orchestrator.ts` to plan provider fallback on usage-limit
 * exhaustion without carrying `getProviderQuotaFailure` on `ProjectionStoreV2Shape`.
 */
export const planAtumProviderFallback = Effect.fn("AtumOrchestrator.planProviderFallback")(
  function* (input: {
    readonly providerInstancesOpt: Option.Option<
      ProviderInstanceRegistry.ProviderInstanceRegistry["Service"]
    >;
    readonly companyModeActive: CompanyModeActive | null;
    readonly settings: ServerSettings;
    readonly workSettings: AtumWorkSettings;
    readonly thread: OrchestrationV2AppThread;
    readonly requested: ModelSelection;
    readonly sql: SqlClient.SqlClient;
  }): Effect.fn.Return<ProviderFallbackDecision | undefined, unknown> {
    if (Option.isNone(input.providerInstancesOpt)) {
      return undefined;
    }
    const instances = input.providerInstancesOpt.value;
    const snapshot = (instanceId: ProviderInstanceId) => {
      if (
        input.companyModeActive !== null &&
        !isCompanyAllowedInstance(input.companyModeActive, instanceId)
      ) {
        return Effect.undefined;
      }
      return instances
        .getInstance(instanceId)
        .pipe(
          Effect.flatMap((instance) =>
            instance === undefined ? Effect.undefined : instance.snapshot.getSnapshot,
          ),
        );
    };
    const order = workFallbackOrder(input.workSettings, input.thread);
    if (order.length === 0) return undefined;
    const now = yield* DateTime.now;
    return yield* selectProviderFallback({
      settings: input.settings,
      thread: input.thread,
      requested: input.requested,
      order,
      nowMs: DateTime.toEpochMillis(now),
      snapshot,
      latestFailure: (selection, shareGoQuota) =>
        getProviderQuotaFailure(input.sql, selection, shareGoQuota),
    });
  },
);
