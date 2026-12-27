import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
import * as AcpRegistryRuntimeCoordinator from "@t3tools/provider-acp-registry/server/AcpRegistryRuntimeCoordinator";
import * as AcpRegistrySupport from "@t3tools/provider-acp-registry/server/AcpRegistrySupport";
import { buildCheckedAcpRegistrySnapshot } from "@t3tools/provider-acp-registry/server/driver";
import { AcpRegistrySettings } from "@t3tools/provider-acp-registry/settings";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import {
  AtumAcpRegistryDriver,
  isHermesAcpSettings,
  projectAtumAcpRegistrySnapshot,
} from "./AtumAcpRegistryDriver.ts";

const decodeSettings = Schema.decodeSync(AcpRegistrySettings);
const local = (commandPath: string, commandArgs: ReadonlyArray<string> = []) =>
  decodeSettings({ source: "local", commandPath, commandArgs });

describe("isHermesAcpSettings (Atum Hermes ACP)", () => {
  it("recognizes Hermes ACP executables and module invocations", () => {
    expect(isHermesAcpSettings(local("/usr/bin/python3", ["-m", "acp_adapter.entry"]))).toBe(true);
    expect(isHermesAcpSettings(local("python3", ["-macp_adapter.entry"]))).toBe(true);
    expect(isHermesAcpSettings(local("/usr/bin/python3", ["-m", "acp_adapter.managed"]))).toBe(true);
    expect(isHermesAcpSettings(local("/opt/venv/bin/python", ["-m", "acp_adapter.server"]))).toBe(
      true,
    );
    expect(
      isHermesAcpSettings(local("python3", ["-m", "acp_adapter.gateway_server", "--stdio"])),
    ).toBe(true);
    expect(isHermesAcpSettings(local("/usr/local/bin/hermes-acp"))).toBe(true);
    expect(isHermesAcpSettings(local("C:\\tools\\hermes-acp.exe", ["--stdio"]))).toBe(true);
    expect(isHermesAcpSettings(local("C:\\tools\\hermes-acp.cmd"))).toBe(false);
    expect(isHermesAcpSettings(local("/usr/bin/python3", ["-m", "acp_adapter.client"]))).toBe(
      false,
    );
  });
});

describe("projectAtumAcpRegistrySnapshot", () => {
  it("names and orders only the managed models admitted by ACP", () => {
    const instanceId = ProviderInstanceId.make("atum-managed");
    const luna = "atum-managed:nguyet-thuc";
    const terra = "atum-managed:nhat-thuc";
    const opus = "atum-managed:opus";
    const reported = [opus, "atum-managed:google-protected", terra, luna].map((id) => ({
      id,
      name: "Old ACP label",
      description: null,
    }));
    const settings = decodeSettings({ agentId: "test-agent" });
    const raw = buildCheckedAcpRegistrySnapshot({
      instanceId,
      displayName: "Test ACP",
      accentColor: undefined,
      continuationKey: "acpRegistry:instance:atum-managed",
      settings,
      checkedAt: "2026-08-13T10:00:00.000Z",
      inspection: {
        status: "ready",
        agentId: "test-agent",
        version: "1.0.0",
        distribution: "npx",
      },
      probe: {
        probe: {
          instanceId,
          ready: true,
          icon: null,
          authMethods: [],
          models: reported,
          currentModelId: luna,
          configOptions: [],
          sessionManagement: {
            canList: false,
            canLoad: false,
            canResume: false,
            canLogout: false,
            canDelete: false,
            canConfigureProviders: false,
          },
        },
        slashCommands: [],
        skills: [],
      },
    });
    const snapshot = projectAtumAcpRegistrySnapshot(raw, settings);
    expect(snapshot.displayName).toBe("Atum");
    expect(snapshot.models.map(({ slug, name, isLegacy }) => [slug, name, isLegacy])).toEqual([
      [luna, "GPT-6 Luna", false],
      [terra, "GPT-6.1 Terra", false],
      [opus, "Opus 5.5", true],
    ]);
    expect(snapshot.models[0]?.isDefault).toBe(true);
  });
});

const driverLayer = TestProviderHost.layer({ runBackgroundWork: false }).pipe(
  Layer.provideMerge(AcpRegistryRuntimeCoordinator.layer),
  Layer.provideMerge(IdAllocator.layer),
  Layer.provideMerge(McpProviderSessions.layer),
  Layer.provideMerge(
    Layer.succeed(
      ProviderEventLoggers.ProviderEventLoggers,
      ProviderEventLoggers.NoOpProviderEventLoggers,
    ),
  ),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.layer(driverLayer, { excludeTestServices: true })("AtumAcpRegistryDriver", (it) => {
  it.effect("signs out through the Copilot CLI without passing ambient tokens", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "atum-copilot-logout-" });
      const command = path.join(dir, "copilot");
      const record = path.join(dir, "local-auth");
      yield* fs.writeFileString(record, "signed in");
      yield* fs.writeFileString(
        command,
        [
          "#!/bin/sh",
          '[ "$*" = "auth logout" ] && [ ! -t 0 ] && [ -z "$GH_TOKEN$GITHUB_TOKEN$COPILOT_GITHUB_TOKEN" ] || exit 1',
          'printf "%s" "signed out" > "$COPILOT_TEST_RECORD"',
        ].join("\n"),
        { mode: 0o700 },
      );
      const instance = yield* AtumAcpRegistryDriver.create({
        instanceId: ProviderInstanceId.make("copilot"),
        displayName: undefined,
        enabled: true,
        environment: [
          { name: "GH_TOKEN", value: "fixture", sensitive: true },
          { name: "GITHUB_TOKEN", value: "fixture", sensitive: true },
          { name: "COPILOT_GITHUB_TOKEN", value: "fixture", sensitive: true },
          { name: "COPILOT_TEST_RECORD", value: record, sensitive: false },
        ],
        config: decodeSettings({ source: "local", commandPath: "copilot", commandArgs: ["--acp"] }),
      }).pipe(
        Effect.provideService(AcpRegistrySupport.AcpRegistryCatalog, {
          search: () => Effect.die("unused search"),
          prepare: () => Effect.die("unused prepare"),
          refreshIndex: () => Effect.succeed(false),
          invalidateIndex: () => Effect.void,
          inspect: () =>
            Effect.succeed({
              status: "missing_runner",
              version: null,
              distribution: "local",
            }),
          uninstallManagedBinary: () => Effect.die("unused uninstall"),
          resolve: () =>
            Effect.succeed({ distribution: "local" as const, spawn: { command, args: [] } }),
        }),
      );
      yield* instance.auth!.logout(Effect.void);
      expect(yield* fs.readFileString(record)).toBe("signed out");
    }),
  );
});
