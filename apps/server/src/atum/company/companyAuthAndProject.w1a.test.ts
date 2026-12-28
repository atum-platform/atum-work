/** W1a integration tests for EnvironmentAuth, ProjectService, RuntimePolicy, AdapterRegistry, and StartGate. */
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthAdministrativeClientScopes,
  CommandId,
  type ManagedPolicyDocument,
  type ModelSelection,
  type OrchestrationV2AppThread,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  type ServerProvider,
  ThreadId,
} from "@t3tools/contracts";
import {
  COMPANY_MANAGED_DRIVER_KIND,
  COMPANY_MANAGED_INSTANCE_ID,
} from "@t3tools/provider-acp/server/adapter";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";

import { DESKTOP_PEER_PAIRING_SUBJECT } from "../desktopPeer/protocol.ts";
import { wrapEnvironmentAuthForAtum } from "../environmentAuthWrapper.ts";
import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as PairingGrantStore from "../../auth/PairingGrantStore.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as SessionStore from "../../auth/SessionStore.ts";
import * as ServerConfig from "../../config.ts";
import * as AgentSourceControlEnvironment from "../../sourceControl/AgentSourceControlEnvironment.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ProviderAdapterRegistry from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as RuntimePolicy from "../../orchestration-v2/RuntimePolicy.ts";
import { wrapProviderAdapterRegistryForCompanyMode } from "./companyAdapterRegistryWrapper.ts";
import { wrapRuntimePolicyForAtum } from "../runtimePolicyWrapper.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ManagedLimits from "../../policy/managedLimits.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as ProviderInstanceRegistry from "../../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as WorkspaceFolders from "../../workspace/WorkspaceFolders.ts";
import {
  CompanyMode,
  type CompanyModeActive,
  computeCompanyProfileDigest,
  layerActive as layerCompanyModeActive,
} from "./companyMode.ts";
import { isPathInsideCompanyRoot } from "./companyProjectGuard.ts";
import { wrapProjectServiceForCompanyMode } from "./companyProjectServiceWrapper.ts";
import { makeDesktopCompanyStartGate } from "./companyStartGate.ts";

const VALID_COMPANY_PROFILE: ManagedPolicyDocument = {
  schemaVersion: 1,
  organization: "Acme Corp",
  limits: {
    maxRuntimeMode: "approval-required",
    webhookTasks: false,
    browserCookieImport: false,
    previewTunnel: false,
    providers: {
      allowedDrivers: [ProviderDriverKind.make("acpRegistry")],
    },
  },
};

function makeCompanyActive(
  workspaceRoot: string,
  overrides: Partial<CompanyModeActive> = {},
): CompanyModeActive {
  return {
    companyId: "comp_w1a",
    designation: { id: "desig_w1a", epoch: 3 },
    homeId: "home_w1a",
    binding: { designation: "desig_w1a", homeId: "home_w1a" },
    boundProjectId: ProjectId.make("project:company-bound"),
    workspaceRoot,
    trustedLaunch: {
      instanceId: COMPANY_MANAGED_INSTANCE_ID,
      driver: COMPANY_MANAGED_DRIVER_KIND,
      commandPath: "/Applications/Atum.app/Contents/Resources/bin/hermes-acp",
      commandArgs: ["--company-managed"],
      environment: { PATH: "/usr/bin:/bin" },
    },
    profileDigest: computeCompanyProfileDigest(VALID_COMPANY_PROFILE),
    effectivePolicyDocument: VALID_COMPANY_PROFILE,
    connectorUrl: undefined,
    connectorToken: undefined,
    ...overrides,
  };
}

const makeBearerRequest = (
  token: string,
  extraHeaders: Record<string, string> = {},
  remoteAddress: string | undefined = "127.0.0.1",
): Parameters<EnvironmentAuth.EnvironmentAuth["Service"]["authenticateHttpRequest"]>[0] =>
  ({
    cookies: {},
    remoteAddress: remoteAddress === undefined ? Option.none() : Option.some(remoteAddress),
    headers: {
      authorization: `Bearer ${token}`,
      ...extraHeaders,
    },
  }) as unknown as Parameters<
    EnvironmentAuth.EnvironmentAuth["Service"]["authenticateHttpRequest"]
  >[0];

describe("W1a Deliverable 3 — EnvironmentAuth company-mode remote surface isolation (§4.3)", () => {
  it.live(
    "retires existing remote sessions & approval codes on startup, keeps loopback Desktop valid, and refuses new remote admissions while allowsConnect stays true",
    () =>
      Effect.gen(function* () {
        // Prove the company policy document keeps allowsConnect=true (managed link remains alive).
        expect(ManagedLimits.allowsConnect({ document: VALID_COMPANY_PROFILE })).toBe(true);

        const tmpRoot = yield* Effect.acquireRelease(
          Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "w1a-auth-root-"))),
          (dir) => Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true })),
        );
        const dbPath = NodePath.join(tmpRoot, "state.sqlite");
        const baseDeps = Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer);

        yield* Effect.gen(function* () {
          // Keep ONE scoped ServerConfig alive across Phase 1 (personal) and Phase 2 (company restart)
          // so both phases share the exact same stateDir, signing secrets, and environmentId on disk.
          const cfg = yield* ServerConfig.ServerConfig;
          const sharedConfig: ServerConfig.ServerConfig["Service"] = {
            ...cfg,
            mode: "web",
            port: 14_773,
            dbPath,
            devUrl: new URL("http://127.0.0.1:5173"),
            devAuthToken: Redacted.make("desktop-bootstrap-token-for-w1a-test"),
          };
          const layerConfig = Layer.succeed(ServerConfig.ServerConfig, sharedConfig);
          const layerDb = SqlitePersistence.layerFromPath(dbPath);

          const personalAuthLayer = wrapEnvironmentAuthForAtum().pipe(
            Layer.provide(ManagedPolicy.layerTest(VALID_COMPANY_PROFILE)),
            Layer.provideMerge(layerDb),
            Layer.provide(ServerSecretStore.layer),
            Layer.provide(ServerEnvironment.layerIdentity),
            Layer.provide(layerConfig),
            Layer.provide(baseDeps),
          );

          // Phase 1: Seed sessions & grants in Personal mode on persistent SQLite DB.
          const seeded = yield* Effect.gen(function* () {
            const auth = yield* EnvironmentAuth.EnvironmentAuth;
            const sessions = yield* SessionStore.SessionStore;
            const grants = yield* PairingGrantStore.PairingGrantStore;

            const desktopLoopback = yield* auth.exchangeBootstrapCredentialForAccessToken(
              "desktop-bootstrap-token-for-w1a-test",
              [...AuthAdministrativeClientScopes],
              { deviceType: "desktop", os: "macOS", browser: "Electron", ipAddress: "127.0.0.1" },
            );
            const remoteBootstrap = yield* auth.exchangeBootstrapCredentialForAccessToken(
              "desktop-bootstrap-token-for-w1a-test",
              [...AuthAdministrativeClientScopes],
              { deviceType: "desktop", os: "macOS", browser: "Chrome", ipAddress: "203.0.113.10" },
            );
            const pairLink = yield* auth.createPairingLink({
              label: "Phone",
            });
            const remotePairToken = yield* auth.exchangeBootstrapCredentialForAccessToken(
              pairLink.credential,
              ["orchestration:read"],
              { deviceType: "mobile", os: "iOS", browser: "Safari", ipAddress: "198.51.100.2" },
            );
            const cloudConnectSession = yield* sessions.issue({
              subject: "cloud-connect",
              method: "bearer-access-token",
              scopes: ["orchestration:read"],
              ttl: Duration.days(7),
              client: { label: "Remote Connect", deviceType: "desktop", ipAddress: "203.0.113.20" },
            });
            const pendingPairLink = yield* auth.createPairingLink({
              label: "Unconsumed",
            });
            const pendingGrantsBefore = yield* grants.listActive();
            expect(pendingGrantsBefore.length).toBeGreaterThan(0);

            return {
              desktopLoopbackToken: desktopLoopback.access_token,
              remoteBootstrapToken: remoteBootstrap.access_token,
              remotePairToken: remotePairToken.access_token,
              cloudConnectToken: cloudConnectSession.token,
              pendingPairCredential: pendingPairLink.credential,
            };
          }).pipe(Effect.provide(personalAuthLayer));

          // Phase 2: Boot EnvironmentAuth on the SAME DB in Company mode.
          const active = makeCompanyActive(tmpRoot);
          const companyAuthLayer = wrapEnvironmentAuthForAtum().pipe(
            Layer.provide(layerCompanyModeActive(active)),
            Layer.provide(ManagedPolicy.layerTest(VALID_COMPANY_PROFILE)),
            Layer.provideMerge(layerDb),
            Layer.provide(ServerSecretStore.layer),
            Layer.provide(ServerEnvironment.layerIdentity),
            Layer.provide(layerConfig),
            Layer.provide(baseDeps),
          );

          yield* Effect.gen(function* () {
            const auth = yield* EnvironmentAuth.EnvironmentAuth;
            const grants = yield* PairingGrantStore.PairingGrantStore;

            expect(yield* grants.listActive()).toEqual([]);

            const desktopOk = yield* auth.authenticateHttpRequest(
              makeBearerRequest(seeded.desktopLoopbackToken, { host: "127.0.0.1:14773" }),
            );
            expect(desktopOk.subject).toBe("reusable-dev-token-child");

            const upgrade = (token: string, ticket?: string) =>
              auth.authenticateWebSocketUpgrade(
                {
                  ...makeBearerRequest(token, { host: "127.0.0.1:14773" }),
                  method: "GET",
                  url: ticket ? `/ws?wsTicket=${ticket}` : "/ws",
                } as Parameters<typeof auth.authenticateWebSocketUpgrade>[0],
                "rpc",
              );
            expect((yield* upgrade(seeded.desktopLoopbackToken)).subject).toBe(desktopOk.subject);
            const desktopTicket = yield* auth.issueWebSocketTicket(desktopOk, { use: "rpc" });
            expect((yield* upgrade("", Redacted.value(desktopTicket.ticket))).subject).toBe(
              desktopOk.subject,
            );
            expect((yield* Effect.exit(upgrade("")))._tag).toBe("Failure");
            for (const subject of ["unknown-client", DESKTOP_PEER_PAIRING_SUBJECT]) {
              const session = yield* auth.issueSession({ subject });
              const ticket = yield* auth.issueWebSocketTicket(session, { use: "rpc" });
              expect((yield* Effect.flip(upgrade(session.token)))._tag).toBe(
                "ServerAuthInvalidCredentialError",
              );
              expect(
                (yield* Effect.flip(
                  upgrade(seeded.desktopLoopbackToken, Redacted.value(ticket.ticket)),
                ))._tag,
              ).toBe("ServerAuthInvalidCredentialError");
            }

            const desktopRendererOk = yield* auth.authenticateHttpRequest(
              makeBearerRequest(seeded.desktopLoopbackToken, {
                host: "127.0.0.1:14773",
                origin: "t3code://app",
              }),
            );
            expect(desktopRendererOk.subject).toBe("reusable-dev-token-child");

            const remoteOriginRejected = yield* Effect.exit(
              auth.authenticateHttpRequest(
                makeBearerRequest(seeded.desktopLoopbackToken, {
                  host: "127.0.0.1:14773",
                  origin: "https://remote.example.com",
                }),
              ),
            );
            expect(Exit.isFailure(remoteOriginRejected)).toBe(true);

            const desktopViaTunnel = yield* Effect.exit(
              auth.authenticateHttpRequest(
                makeBearerRequest(seeded.desktopLoopbackToken, {
                  host: "env.connect.atum.app",
                  "x-forwarded-for": "203.0.113.5",
                }),
              ),
            );
            expect(Exit.isFailure(desktopViaTunnel)).toBe(true);

            for (const revokedToken of [
              seeded.remoteBootstrapToken,
              seeded.remotePairToken,
              seeded.cloudConnectToken,
            ]) {
              const exit = yield* Effect.exit(
                auth.authenticateHttpRequest(makeBearerRequest(revokedToken)),
              );
              expect(Exit.isFailure(exit)).toBe(true);
            }

            const exchangePending = yield* Effect.exit(
              auth.exchangeBootstrapCredentialForAccessToken(
                seeded.pendingPairCredential,
                ["orchestration:read"],
                { deviceType: "mobile", ipAddress: "127.0.0.1" },
              ),
            );
            expect(Exit.isFailure(exchangePending)).toBe(true);

            const lateGrant = yield* grants.issueOneTimeToken({ subject: "one-time-token" });
            const browser = yield* Effect.exit(
              auth.createBrowserSession(lateGrant.credential, {
                deviceType: "mobile",
                ipAddress: "127.0.0.1",
              }),
            );
            expect(Exit.isFailure(browser)).toBe(true);

            const newPairExit = yield* Effect.exit(auth.createPairingLink({ label: "Blocked" }));
            expect(Exit.isFailure(newPairExit)).toBe(true);

            const connectCredExit = yield* Effect.exit(
              auth.issueConnectCredential({
                proofKeyThumbprint: "test-jkt-blocked",
                requireApproval: false,
              }),
            );
            expect(Exit.isFailure(connectCredExit)).toBe(true);

            const remoteBootstrapNew = yield* Effect.exit(
              auth.exchangeBootstrapCredentialForAccessToken(
                "desktop-bootstrap-token-for-w1a-test",
                [...AuthAdministrativeClientScopes],
                { deviceType: "desktop", ipAddress: "203.0.113.99" },
              ),
            );
            expect(Exit.isFailure(remoteBootstrapNew)).toBe(true);

            const mcpExit = yield* Effect.exit(
              auth.authenticateMcpClient(makeBearerRequest(seeded.desktopLoopbackToken)),
            );
            expect(Exit.isFailure(mcpExit)).toBe(true);
          }).pipe(Effect.provide(companyAuthLayer));
        }).pipe(
          Effect.provide(
            ServerConfig.layerTest(tmpRoot, { prefix: "w1a-auth-" }).pipe(Layer.provide(baseDeps)),
          ),
        );
      }).pipe(Effect.scoped),
  );
});

describe("W1a Deliverables 2, 4, 6, 7 — Project guard, RuntimePolicy, AdapterRegistry, StartGate HTTP client", () => {
  it.live(
    "enforces symlink-safe workspaceRoot containment and single-project ProjectService wrapper (and leaves personal mode unchanged)",
    () =>
      Effect.gen(function* () {
        const tmpBase = yield* Effect.acquireRelease(
          Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "w1a-proj-"))),
          (dir) => Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true })),
        );
        const companyRoot = NodePath.join(tmpBase, "company-workspace");
        const insideDir = NodePath.join(companyRoot, "repo");
        const outsideDir = NodePath.join(tmpBase, "outside-repo");
        const escapingSymlink = NodePath.join(companyRoot, "escape-link");
        NodeFS.mkdirSync(insideDir, { recursive: true });
        NodeFS.mkdirSync(outsideDir, { recursive: true });
        NodeFS.symlinkSync(outsideDir, escapingSymlink);

        expect(isPathInsideCompanyRoot(companyRoot, companyRoot)).toBe(true);
        expect(isPathInsideCompanyRoot(insideDir, companyRoot)).toBe(true);
        expect(isPathInsideCompanyRoot(outsideDir, companyRoot)).toBe(false);
        expect(isPathInsideCompanyRoot(escapingSymlink, companyRoot)).toBe(false);

        const boundProjectId = ProjectId.make("project:company-bound");
        const secondProjectId = ProjectId.make("project:second");
        const active = makeCompanyActive(companyRoot, { boundProjectId });

        const createdIds: Array<ProjectId> = [];
        let updatedRootCount = 0;

        const fakeProjectServiceLayer = Layer.succeed(ProjectService.ProjectService, {
          create: (input: ProjectService.ProjectCreateInput) =>
            Effect.sync(() => {
              createdIds.push(input.projectId);
              return { projectId: input.projectId } as never;
            }),
          bootstrap: (input: ProjectService.ProjectBootstrapInput) =>
            Effect.sync(() => {
              createdIds.push(input.projectId);
              return { projectId: input.projectId } as never;
            }),
          update: (input: ProjectService.ProjectUpdateInput) =>
            Effect.sync(() => {
              if (input.workspaceRoot !== undefined) updatedRootCount += 1;
              return { projectId: input.projectId } as never;
            }),
          delete: () => Effect.void,
          get: () => Effect.succeed(undefined as never),
          list: () => Effect.succeed([]),
        } as unknown as ProjectService.ProjectService["Service"]);

        const layerDb = SqlitePersistence.layerMemory;
        const wrappedCompanyLayer = wrapProjectServiceForCompanyMode(fakeProjectServiceLayer).pipe(
          Layer.provide(layerCompanyModeActive(active)),
          Layer.provide(ProjectStore.layer.pipe(Layer.provide(layerDb))),
          Layer.provide(layerDb),
        );

        yield* Effect.gen(function* () {
          const svc = yield* ProjectService.ProjectService;

          yield* svc.create({
            commandId: CommandId.make("cmd:create-bound"),
            projectId: boundProjectId,
            title: "Company Repo",
            workspaceRoot: insideDir,
          });
          expect(createdIds).toEqual([boundProjectId]);

          const secondExit = yield* Effect.exit(
            svc.create({
              commandId: CommandId.make("cmd:create-second"),
              projectId: secondProjectId,
              title: "Second",
              workspaceRoot: insideDir,
            }),
          );
          expect(Exit.isFailure(secondExit)).toBe(true);

          const outsideExit = yield* Effect.exit(
            svc.create({
              commandId: CommandId.make("cmd:create-outside"),
              projectId: boundProjectId,
              title: "Outside",
              workspaceRoot: outsideDir,
            }),
          );
          expect(Exit.isFailure(outsideExit)).toBe(true);

          const symlinkExit = yield* Effect.exit(
            svc.create({
              commandId: CommandId.make("cmd:create-symlink"),
              projectId: boundProjectId,
              title: "Symlink",
              workspaceRoot: escapingSymlink,
            }),
          );
          expect(Exit.isFailure(symlinkExit)).toBe(true);

          const rootUpdateExit = yield* Effect.exit(
            svc.update({
              commandId: CommandId.make("cmd:update-root"),
              projectId: boundProjectId,
              workspaceRoot: companyRoot,
            }),
          );
          expect(Exit.isFailure(rootUpdateExit)).toBe(true);
          expect(updatedRootCount).toBe(0);

          yield* svc.update({
            commandId: CommandId.make("cmd:update-title"),
            projectId: boundProjectId,
            title: "Renamed Title",
          });
        }).pipe(Effect.provide(wrappedCompanyLayer));

        createdIds.length = 0;
        const wrappedPersonalLayer = wrapProjectServiceForCompanyMode(fakeProjectServiceLayer).pipe(
          Layer.provide(ProjectStore.layer.pipe(Layer.provide(layerDb))),
          Layer.provide(layerDb),
        );
        yield* Effect.gen(function* () {
          const svc = yield* ProjectService.ProjectService;
          yield* svc.create({
            commandId: CommandId.make("cmd:personal-1"),
            projectId: secondProjectId,
            title: "Personal Outside",
            workspaceRoot: outsideDir,
          });
          yield* svc.update({
            commandId: CommandId.make("cmd:personal-root"),
            projectId: secondProjectId,
            workspaceRoot: insideDir,
          });
          expect(createdIds).toEqual([secondProjectId]);
          expect(updatedRootCount).toBe(1);
        }).pipe(Effect.provide(wrappedPersonalLayer));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "restricts ProviderAdapterRegistry to atum-managed (acpRegistry) in company mode and leaves all adapters visible in personal mode",
    () =>
      Effect.gen(function* () {
        const fakeAdapter = (
          id: string,
          driver: string,
        ): ProviderAdapter.ProviderAdapter["Service"] =>
          ({
            instanceId: ProviderInstanceId.make(id),
            driver: ProviderDriverKind.make(driver),
            getCapabilities: () => Effect.die("unused"),
            planSelectionTransition: () => Effect.die("unused"),
            openSession: () => Effect.die("unused"),
          }) as unknown as ProviderAdapter.ProviderAdapter["Service"];

        const adapters = [
          fakeAdapter("codex", "codex"),
          fakeAdapter("claudeAgent", "claudeAgent"),
          fakeAdapter("acp-other", "acpRegistry"),
          fakeAdapter("atum-managed", "acpRegistry"),
        ];
        const active = makeCompanyActive(NodeOS.tmpdir());

        yield* Effect.gen(function* () {
          const reg = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
          const listed = yield* reg.list();
          expect(listed).toEqual([ProviderInstanceId.make("atum-managed")]);
          const managed = yield* reg.get(ProviderInstanceId.make("atum-managed"));
          expect(managed.instanceId).toBe("atum-managed");
          for (const blocked of ["codex", "claudeAgent", "acp-other"]) {
            const exit = yield* Effect.exit(reg.get(ProviderInstanceId.make(blocked)));
            expect(Exit.isFailure(exit)).toBe(true);
          }
        }).pipe(
          Effect.provide(
            wrapProviderAdapterRegistryForCompanyMode(
              ProviderAdapterRegistry.layerFromAdapters(adapters),
            ).pipe(Layer.provide(layerCompanyModeActive(active))),
          ),
        );

        yield* Effect.gen(function* () {
          const reg = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
          const listed = yield* reg.list();
          expect(listed).toEqual([
            ProviderInstanceId.make("codex"),
            ProviderInstanceId.make("claudeAgent"),
            ProviderInstanceId.make("acp-other"),
            ProviderInstanceId.make("atum-managed"),
          ]);
        }).pipe(Effect.provide(ProviderAdapterRegistry.layerFromAdapters(adapters)));
      }),
  );

  it.live(
    "enforces companyBinding and workspaceRoot containment in RuntimePolicy on every turn start",
    () =>
      Effect.gen(function* () {
        const tmpBase = yield* Effect.acquireRelease(
          Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "w1a-rt-"))),
          (dir) => Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true })),
        );
        const companyRoot = NodePath.join(tmpBase, "company");
        const insideDir = NodePath.join(companyRoot, "repo");
        const outsideDir = NodePath.join(tmpBase, "outside");
        NodeFS.mkdirSync(insideDir, { recursive: true });
        NodeFS.mkdirSync(outsideDir, { recursive: true });

        const projectId = ProjectId.make("project:company-bound");
        const active = makeCompanyActive(companyRoot, { boundProjectId: projectId });
        const instanceId = ProviderInstanceId.make("atum-managed");
        const modelSelection: ModelSelection = { instanceId, model: "managed-default" };
        const now = DateTime.makeUnsafe("2026-12-14T00:00:00.000Z");

        const makeThread = (
          worktreePath: string | null,
          companyBinding: OrchestrationV2AppThread["companyBinding"],
        ): OrchestrationV2AppThread => ({
          id: ThreadId.make("thread:rt-1"),
          projectId,
          title: "RT",
          providerInstanceId: instanceId,
          modelSelection,
          runtimeMode: "approval-required",
          interactionMode: "default",
          branch: null,
          worktreePath,
          activeProviderThreadId: null,
          lineage: {
            parentThreadId: null,
            relationshipToParent: null,
            rootThreadId: ThreadId.make("thread:rt-1"),
          },
          forkedFrom: null,
          createdBy: "user",
          creationSource: "web",
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
          ...(companyBinding !== undefined ? { companyBinding } : {}),
        });

        const rtLayer = wrapRuntimePolicyForAtum(RuntimePolicy.layerFromProjectStore).pipe(
          Layer.provide(layerCompanyModeActive(active)),
          Layer.provide(ServerSettings.layerTest({})),
          Layer.provide(
            Layer.mock(WorkspaceFolders.WorkspaceFolders)({
              forThread: () => Effect.succeed({ folders: [], extraRoots: [] }),
            }),
          ),
          Layer.provide(AgentSourceControlEnvironment.layer),
          Layer.provide(
            Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
              getInstance: () =>
                Effect.succeed({
                  snapshot: {
                    getSnapshot: Effect.succeed({
                      supportedRuntimeModes: ["approval-required"],
                    } as unknown as ServerProvider),
                  },
                } as ProviderInstance),
              listInstances: Effect.succeed([]),
              listUnavailable: Effect.succeed([]),
              streamChanges: Stream.empty,
              subscribeChanges: Effect.never,
            }),
          ),
          Layer.provide(
            Layer.mock(ProjectStore.ProjectStoreV2)({
              get: () =>
                Effect.succeedSome({
                  projectId,
                  title: "Company",
                  workspaceRoot: insideDir,
                  defaultModelSelection: null,
                  defaultThreadEnvMode: null,
                  hasCustomTitle: false,
                  autoPull: false,
                  faviconPath: null,
                  projectIcon: null,
                  scripts: [],
                  trackedFolders: [],
                  pinnedAt: null,
                  archivedAt: null,
                  createdAt: "2026-12-14T00:00:00.000Z",
                  updatedAt: "2026-12-14T00:00:00.000Z",
                  deletedAt: null,
                }),
            }),
          ),
        );

        yield* Effect.gen(function* () {
          const policy = yield* RuntimePolicy.RuntimePolicyV2;

          const resolved = yield* policy.resolve({
            thread: makeThread(null, active.binding),
            modelSelection,
          });
          expect(resolved.cwd).toBe(insideDir);

          const missingBinding = yield* Effect.exit(
            policy.resolve({ thread: makeThread(null, undefined), modelSelection }),
          );
          expect(Exit.isFailure(missingBinding)).toBe(true);

          const foreignBinding = yield* Effect.exit(
            policy.resolve({
              thread: makeThread(null, { designation: "desig_other", homeId: "home_other" }),
              modelSelection,
            }),
          );
          expect(Exit.isFailure(foreignBinding)).toBe(true);

          const outsideCwd = yield* Effect.exit(
            policy.resolve({ thread: makeThread(outsideDir, active.binding), modelSelection }),
          );
          expect(Exit.isFailure(outsideCwd)).toBe(true);
        }).pipe(Effect.provide(rtLayer));
      }).pipe(Effect.scoped),
  );

  it.live(
    "Desktop HTTP CompanyStartGate enforces loopback-only connector and fails closed on refusal, HTTP 500, malformed JSON, or missing config",
    () =>
      Effect.gen(function* () {
        let mode: "allow" | "deny" | "error500" | "badjson" = "allow";
        let lastAuthHeader: string | undefined;
        let lastBody: Record<string, unknown> | undefined;

        const server = yield* Effect.acquireRelease(
          Effect.promise(
            () =>
              new Promise<NodeHttp.Server>((resolve) => {
                const srv = NodeHttp.createServer((req, res) => {
                  lastAuthHeader = req.headers.authorization;
                  const chunks: Array<Buffer> = [];
                  req.on("data", (c: Buffer) => chunks.push(c));
                  req.on("end", () => {
                    try {
                      lastBody = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<
                        string,
                        unknown
                      >;
                    } catch {
                      lastBody = undefined;
                    }
                    if (req.url !== "/company-run-open") {
                      res.statusCode = 404;
                      res.end("not found");
                      return;
                    }
                    if (mode === "allow") {
                      res.statusCode = 200;
                      res.setHeader("content-type", "application/json");
                      res.end(
                        JSON.stringify({
                          allowed: true,
                          reservationId: "res_123",
                          grantGeneration: 4,
                        }),
                      );
                    } else if (mode === "deny") {
                      res.statusCode = 200;
                      res.setHeader("content-type", "application/json");
                      res.end(
                        JSON.stringify({
                          allowed: false,
                          reason: "stale_epoch",
                          detail: "epoch rotated",
                        }),
                      );
                    } else if (mode === "error500") {
                      res.statusCode = 500;
                      res.end("boom");
                    } else {
                      res.statusCode = 200;
                      res.end("{broken-json");
                    }
                  });
                });
                srv.listen(0, "127.0.0.1", () => resolve(srv));
              }),
          ),
          (srv) => Effect.promise(() => new Promise<void>((resolve) => srv.close(() => resolve()))),
        );

        const addr = server.address();
        const port = typeof addr === "object" && addr !== null ? addr.port : 0;
        const connectorOrigin = `http://127.0.0.1:${port}`;

        const sampleReq = {
          designation: "desig_w1a",
          designationEpoch: 3,
          homeId: "home_w1a",
          threadId: ThreadId.make("thread:gate-1"),
          runId: RunId.make("run:gate-1"),
          origin: { kind: "ticket" as const, ticket: "tkt_1", actorRef: "user_1" },
        };

        const gate = makeDesktopCompanyStartGate({
          connectorUrl: connectorOrigin,
          connectorToken: "secret-connector-tok",
          timeoutMs: 2_000,
        });

        mode = "allow";
        const ok = yield* gate.authorizeRunStart(sampleReq);
        expect(ok).toEqual({ allowed: true, reservationId: "res_123", grantGeneration: 4 });
        expect(lastAuthHeader).toBe("Bearer secret-connector-tok");
        expect(lastBody?.designation).toBe("desig_w1a");
        expect(lastBody?.designationEpoch).toBe(3);
        expect(lastBody?.runId).toBe("run:gate-1");

        mode = "deny";
        const denied = yield* gate.authorizeRunStart(sampleReq);
        expect(denied).toEqual({
          allowed: false,
          reason: "stale_epoch",
          detail: "epoch rotated",
        });

        mode = "error500";
        const err500 = yield* gate.authorizeRunStart(sampleReq);
        expect(err500.allowed).toBe(false);

        mode = "badjson";
        const badJson = yield* gate.authorizeRunStart(sampleReq);
        expect(badJson.allowed).toBe(false);

        const missingGate = makeDesktopCompanyStartGate({
          connectorUrl: undefined,
          connectorToken: undefined,
        });
        const missingRes = yield* missingGate.authorizeRunStart(sampleReq);
        expect(missingRes.allowed).toBe(false);

        const remoteGate = makeDesktopCompanyStartGate({
          connectorUrl: "https://evil.example.com",
          connectorToken: "tok",
        });
        const remoteRes = yield* remoteGate.authorizeRunStart(sampleReq);
        expect(remoteRes.allowed).toBe(false);
      }).pipe(Effect.scoped),
  );
});

// Keep CompanyMode type reference clean.
void CompanyMode;
