import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { NodeHttpServer } from "@effect/platform-node";
import * as NodeHttpPlatform from "@effect/platform-node/NodeHttpPlatform";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpRouter from "effect/http/HttpRouter";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as AssetAccess from "../assets/AssetAccess.ts";
import * as AssetSigner from "../assets/AssetSigner.ts";
import * as NativeAppIconResolver from "../assets/NativeAppIconResolver.ts";
import * as WorkspacePreviewRevisions from "../assets/WorkspacePreviewRevisions.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { layerAssetRoute } from "../http.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectFaviconResolver from "../project/ProjectFaviconResolver.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as T3ProjectFileLoader from "../project/T3ProjectFileLoader.ts";
import * as BuiltInDrivers from "../sourceControl/builtInDrivers.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as CompanyMode from "./company/companyMode.ts";
import {
  extractMcpThreadMessageMedia,
  MCP_THREAD_MEDIA_MAX_BYTES,
  MCP_THREAD_MEDIA_MAX_ITEMS_PER_MESSAGE,
  type McpThreadMessageMedia,
} from "./mcpThreadMedia.ts";

// Minimal valid magic-byte payloads for all four supported image formats.
const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const JPEG_BYTES = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
  0xff, 0xd9,
]);
const GIF_BYTES = new Uint8Array([
  0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x3b,
]);
const WEBP_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x14, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
]);

const environmentId = EnvironmentId.make("env:mcp-thread-media-test");
const projectId = ProjectId.make("project:mcp-thread-media-test");
const threadId = ThreadId.make("thread:mcp-thread-media-test");
const runId = RunId.make("run:mcp-thread-media-test");
const providerInstanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const occurredAt = DateTime.makeUnsafe("2026-12-27T04:00:00.000Z");

const makeAssetLayer = () => {
  const layerConfig = ServerConfig.ServerConfig.layerTest(process.cwd(), {
    prefix: "t3-mcp-thread-media-",
  });
  const layerHost = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
  const layerDeps = Layer.mergeAll(
    NodeHttpPlatform.layer,
    layerConfig,
    WorkspacePaths.layer,
    WorkspacePreviewRevisions.layer,
    Layer.succeed(BuiltInDrivers.SourceControlDrivers, BuiltInDrivers.fromInstances([])),
    Layer.succeed(
      RepositoryIdentityResolver.RepositoryIdentityResolver,
      RepositoryIdentityResolver.RepositoryIdentityResolver.of({
        resolve: () => Effect.succeed(null),
      }),
    ),
    ProjectFaviconResolver.layer.pipe(
      Layer.provide(WorkspacePaths.layer),
      Layer.provide(T3ProjectFileLoader.layer),
    ),
    NativeAppIconResolver.layer.pipe(Layer.provide(layerConfig)),
    AssetSigner.layer.pipe(
      Layer.provideMerge(ServerSecretStore.layer.pipe(Layer.provide(layerConfig))),
    ),
  );
  return layerDeps.pipe(Layer.provideMerge(layerHost));
};

const makeFullMcpTestLayer = (sessionScope: McpInvocationContext.McpInvocationScope) => {
  const base = McpToolkitSupport.makeMcpTestBaseLayer({
    prefix: "t3-mcp-thread-media-e2e-",
    name: "mcp-thread-media-e2e",
    environmentDescriptor: {
      environmentId,
      label: "MCP Media Test",
      platform: { os: "darwin", arch: "arm64" },
      serverVersion: "0.0.0-test",
      capabilities: {
        repositoryIdentity: true,
        mcpModeLimitHeader: true,
        linkFence: true,
      },
    },
  });
  const assetSupport = Layer.mergeAll(
    NodeHttpPlatform.layer,
    AssetSigner.layer,
    NativeAppIconResolver.layer,
    WorkspacePreviewRevisions.layer,
  );
  const layerRegistry = Layer.succeed(
    McpSessionRegistry.McpSessionRegistry,
    McpSessionRegistry.McpSessionRegistry.of({
      issue: ({ threadId: id, providerInstanceId: instanceId }) =>
        Effect.succeed({
          config: {
            environmentId,
            threadId: id,
            providerSessionId: `mcp-media:${id}`,
            providerInstanceId: instanceId,
            endpoint: "http://127.0.0.1/mcp",
            authorizationHeader: `Bearer mcp-media:${id}`,
            browserToolsAvailable: true,
          },
        }),
      resolve: (token) =>
        Effect.succeed(
          token === "relay-token"
            ? (sessionScope as unknown as McpInvocationContext.McpThreadInvocationScope)
            : undefined,
        ),
      touch: () => Effect.void,
      revokeProviderSession: () => Effect.void,
      revokeThread: () => Effect.void,
      revokeAll: Effect.void,
    }),
  );
  return Layer.mergeAll(assetSupport, layerRegistry).pipe(Layer.provideMerge(base));
};

const makeClientScope = (sessionId: string): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: `client:${sessionId}`,
  thread: undefined,
  client: {
    sessionId,
    label: "Matrix Delivery Relay",
    access: "full-access",
  },
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
});

describe("mcpThreadMedia", () => {
  it.live(
    "extracts exact trace-format angle-bracket Antigravity brain image paths with spaces, mints signed asset URLs, and serves exact bytes via layerAssetRoute with zero cookies",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const shared = yield* Layer.build(makeFullMcpTestLayer(makeClientScope("asset-route-1")));
          const fs = yield* FileSystem.FileSystem.pipe(Effect.provide(shared));
          const path = yield* Path.Path.pipe(Effect.provide(shared));
          const workspaceRoot = yield* fs.makeTempDirectoryScoped({
            prefix: "atum-media-workspace-",
          });
          const tempBase = yield* fs.makeTempDirectoryScoped({
            prefix: "atum-media-trace-",
          });
          const brainDir = path.join(
            tempBase,
            "Atum Matrix Candidate",
            "candidate",
            "1257f07a",
            "work",
            "server",
            "userdata",
            "providers",
            "antigravity",
            "abc",
            "antigravity-acp",
            "brain",
            "conv-1",
          );
          yield* fs.makeDirectory(brainDir, { recursive: true });
          const imagePath = path.join(brainDir, "eyewear_guide_1798342100132.jpg");
          yield* fs.writeFile(imagePath, JPEG_BYTES);

          const markdown = [
            "Here is your personalized visual guide:",
            "",
            `![Eyewear Style Guide for Refined Facial Features](<${imagePath}>)`,
          ].join("\n");

          const media = yield* extractMcpThreadMessageMedia({
            markdown,
            threadId,
            workspaceRoot,
          }).pipe(Effect.provide(shared));

          expect(media).toHaveLength(1);
          const item = media[0]!;
          expect(item).toMatchObject({
            source: imagePath,
            alt: "Eyewear Style Guide for Refined Facial Features",
            mimeType: "image/jpeg",
            sizeBytes: JPEG_BYTES.byteLength,
            filename: "eyewear_guide_1798342100132.jpg",
          });
          expect(item.relativeUrl).toMatch(
            /^\/api\/assets\/[^/]+\/eyewear_guide_1798342100132\.jpg$/,
          );

          // Verify resolveAsset + HTTP GET via layerAssetRoute with zero cookies or auth headers.
          const suffix = item.relativeUrl.slice(`${AssetAccess.ASSET_ROUTE_PREFIX}/`.length);
          const sep = suffix.indexOf("/");
          const resolved = yield* AssetAccess.resolveAsset(
            suffix.slice(0, sep),
            suffix.slice(sep + 1),
          ).pipe(Effect.provide(shared));
          expect(resolved).toMatchObject({
            kind: "file",
            mimeType: "image/jpeg",
          });

          const { handler, dispose } = HttpRouter.toWebHandler(
            layerAssetRoute.pipe(Layer.provideMerge(Layer.succeedContext(shared))),
            { disableLogger: true },
          );
          yield* Effect.addFinalizer(() => Effect.promise(dispose));

          const response = yield* Effect.promise(() =>
            handler(new Request(`http://localhost${item.relativeUrl}`)),
          );
          expect(response.status).toBe(200);
          expect(response.headers.get("content-type")).toBe("image/jpeg");
          expect(response.headers.get("x-content-type-options")).toBe("nosniff");
          expect(new Uint8Array(yield* Effect.promise(() => response.arrayBuffer()))).toEqual(
            JPEG_BYTES,
          );
        }),
      ),
  );

  it.effect(
    "supports PNG/JPEG/GIF/WebP, file:// URLs, HTML <img>, omits empty alt, and ignores code blocks and plain links",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const shared = yield* Layer.build(makeAssetLayer());
          const fs = yield* FileSystem.FileSystem.pipe(Effect.provide(shared));
          const path = yield* Path.Path.pipe(Effect.provide(shared));
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "atum-media-formats-" });

          const pngPath = path.join(dir, "diagram.png");
          const jpgPath = path.join(dir, "my photo.jpg");
          const gifPath = path.join(dir, "motion.gif");
          const webpPath = path.join(dir, "render 1.webp");
          const emptyAltPath = path.join(dir, "blank_alt.png");
          const codeOnlyPath = path.join(dir, "code_only.png");
          const linkOnlyPath = path.join(dir, "link_only.png");

          yield* fs.writeFile(pngPath, PNG_BYTES);
          yield* fs.writeFile(jpgPath, JPEG_BYTES);
          yield* fs.writeFile(gifPath, GIF_BYTES);
          yield* fs.writeFile(webpPath, WEBP_BYTES);
          yield* fs.writeFile(emptyAltPath, PNG_BYTES);
          yield* fs.writeFile(codeOnlyPath, PNG_BYTES);
          yield* fs.writeFile(linkOnlyPath, PNG_BYTES);

          const encodedWebpFileUrl = `file://${encodeURI(webpPath)}`;
          const markdown = [
            "```markdown",
            `![Should Be Ignored](${codeOnlyPath})`,
            "```",
            `Inline code \`![Ignored](${codeOnlyPath})\` and plain link [Link](${linkOnlyPath}).`,
            "",
            `![Architecture Diagram](${pngPath})`,
            `![Portrait Study](<${jpgPath}> "Optional Title")`,
            `<img alt="Looping Preview" src="${gifPath}" width="400" />`,
            `![WebP Render](${encodedWebpFileUrl})`,
            `![   ](${emptyAltPath})`,
          ].join("\n");

          const media = yield* extractMcpThreadMessageMedia({ markdown, threadId }).pipe(
            Effect.provide(shared),
          );

          expect(media).toHaveLength(5);
          expect(media[0]).toMatchObject({
            source: pngPath,
            alt: "Architecture Diagram",
            mimeType: "image/png",
            sizeBytes: PNG_BYTES.byteLength,
            filename: "diagram.png",
          });
          expect(media[1]).toMatchObject({
            source: jpgPath,
            alt: "Portrait Study",
            mimeType: "image/jpeg",
            sizeBytes: JPEG_BYTES.byteLength,
            filename: "my photo.jpg",
          });
          expect(media[2]).toMatchObject({
            source: gifPath,
            alt: "Looping Preview",
            mimeType: "image/gif",
            sizeBytes: GIF_BYTES.byteLength,
            filename: "motion.gif",
          });
          expect(media[3]).toMatchObject({
            source: encodedWebpFileUrl,
            alt: "WebP Render",
            mimeType: "image/webp",
            sizeBytes: WEBP_BYTES.byteLength,
            filename: "render 1.webp",
          });
          expect(media[4]).toMatchObject({
            source: emptyAltPath,
            mimeType: "image/png",
            sizeBytes: PNG_BYTES.byteLength,
            filename: "blank_alt.png",
          });
          expect("alt" in media[4]!).toBe(false);
        }),
      ),
  );

  it.effect(
    "enforces strict security and bounds: magic bytes, size limits, dedup, max 8, internal paths, symlinks, and company-mode isolation",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const shared = yield* Layer.build(makeAssetLayer());
          const fs = yield* FileSystem.FileSystem.pipe(Effect.provide(shared));
          const path = yield* Path.Path.pipe(Effect.provide(shared));
          const config = yield* ServerConfig.ServerConfig.pipe(Effect.provide(shared));
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "atum-media-security-" });

          // Valid image + symlink alias pointing to the same image (must dedup).
          const validPath = path.join(dir, "valid.png");
          const aliasSymlink = path.join(dir, "alias.png");
          yield* fs.writeFile(validPath, PNG_BYTES);
          yield* fs.symlink(validPath, aliasSymlink);

          // Spoofed HTML bytes renamed to .png (must reject via magic signature).
          const spoofedPng = path.join(dir, "spoofed.png");
          yield* fs.writeFileString(spoofedPng, "<html><script>alert(1)</script></html>");

          // Empty 0-byte JPEG (must reject).
          const emptyJpg = path.join(dir, "empty.jpg");
          yield* fs.writeFile(emptyJpg, new Uint8Array());

          // Oversized PNG (> 10 MiB, must reject).
          const oversizedPng = path.join(dir, "oversized.png");
          const tooBig = new Uint8Array(MCP_THREAD_MEDIA_MAX_BYTES + 1);
          tooBig.set(PNG_BYTES, 0);
          yield* fs.writeFile(oversizedPng, tooBig);

          // Unsupported extensions (.svg, .heic) + symlink from .png -> .svg.
          const svgPath = path.join(dir, "vector.svg");
          const heicPath = path.join(dir, "photo.heic");
          const svgSymlinkAsPng = path.join(dir, "sneaky.png");
          yield* fs.writeFileString(svgPath, "<svg xmlns='http://www.w3.org/2000/svg'/>");
          yield* fs.writeFile(heicPath, PNG_BYTES);
          yield* fs.symlink(svgPath, svgSymlinkAsPng);

          // Server-internal path inside secretsDir with valid PNG bytes (must reject via AssetAccess).
          yield* fs.makeDirectory(config.secretsDir, { recursive: true });
          const secretPng = path.join(config.secretsDir, "token.png");
          yield* fs.writeFile(secretPng, PNG_BYTES);

          // Missing file (fail-soft).
          const missingPng = path.join(dir, "does-not-exist.png");

          const securityMarkdown = [
            `![Spoofed](${spoofedPng})`,
            `![Empty](${emptyJpg})`,
            `![Oversized](${oversizedPng})`,
            `![SVG](${svgPath})`,
            `![HEIC](${heicPath})`,
            `![Sneaky Symlink](${svgSymlinkAsPng})`,
            `![Secret](${secretPng})`,
            `![Missing](${missingPng})`,
            "![Remote](https://example.com/pic.png)",
            "![Relative](./local.png)",
            "![UNC](//evil-host/share/pic.png)",
            `![First Valid](${validPath})`,
            `![Duplicate Bare](${validPath})`,
            `![Duplicate File URL](file://${encodeURI(validPath)})`,
            `![Duplicate Symlink](${aliasSymlink})`,
          ].join("\n");

          const securityMedia = yield* extractMcpThreadMessageMedia({
            markdown: securityMarkdown,
            threadId,
          }).pipe(Effect.provide(shared));
          expect(securityMedia).toHaveLength(1);
          expect(securityMedia[0]).toMatchObject({
            source: validPath,
            alt: "First Valid",
            mimeType: "image/png",
            filename: "valid.png",
          });

          // A renderer saving a new revision during URL issuance invalidates the old metadata.
          const updating = path.join(dir, "render.PNG");
          yield* fs.writeFile(updating, PNG_BYTES);
          const updatingPath = yield* fs.realPath(updating);
          const updatedBytes = new Uint8Array([...PNG_BYTES, 0]);
          const updatingSource = `${updating}?v=1#preview`;
          const renderMarkdown = `![Render](${updatingSource} "Preview")`;
          const duringSave = yield* extractMcpThreadMessageMedia({
            markdown: renderMarkdown,
            threadId,
          }).pipe(
            Effect.provideService(FileSystem.FileSystem, {
              ...fs,
              stat: (file) =>
                file === updatingPath
                  ? fs.writeFile(file, updatedBytes).pipe(Effect.andThen(fs.stat(file)))
                  : fs.stat(file),
            }),
            Effect.provide(shared),
          );
          expect(duringSave).toEqual([]);
          const afterSave = yield* extractMcpThreadMessageMedia({
            markdown: renderMarkdown,
            threadId,
          }).pipe(Effect.provide(shared));
          expect(afterSave).toEqual([
            {
              source: updatingSource,
              alt: "Render",
              filename: "render.PNG",
              mimeType: "image/png",
              sizeBytes: updatedBytes.length,
              relativeUrl: expect.stringMatching(/^\/api\/assets\//),
            },
          ]);

          // Cap at max 8 valid images per message even when 10 valid + 1 missing exist.
          const manyLines: Array<string> = [`![Missing](${missingPng})`];
          for (let i = 1; i <= 10; i += 1) {
            const p = path.join(dir, `img_${i}.png`);
            yield* fs.writeFile(p, PNG_BYTES);
            manyLines.push(`![Image ${i}](${p})`);
          }
          const cappedMedia = yield* extractMcpThreadMessageMedia({
            markdown: manyLines.join("\n"),
            threadId,
          }).pipe(Effect.provide(shared));
          expect(cappedMedia).toHaveLength(MCP_THREAD_MEDIA_MAX_ITEMS_PER_MESSAGE);
          expect(cappedMedia.map((entry) => entry.filename)).toEqual([
            "img_1.png",
            "img_2.png",
            "img_3.png",
            "img_4.png",
            "img_5.png",
            "img_6.png",
            "img_7.png",
            "img_8.png",
          ]);

          // Company-mode isolation: allow images inside company root, block outside paths.
          const companyRoot = yield* fs.makeTempDirectoryScoped({ prefix: "atum-company-root-" });
          const insideCompanyImg = path.join(companyRoot, "approved.jpg");
          yield* fs.writeFile(insideCompanyImg, JPEG_BYTES);
          const companyActive = {
            companyId: "co-test",
            designation: { id: "desig-1", epoch: 1 },
            homeId: "home-1",
            binding: {
              designation: { id: "desig-1", epoch: 1 },
              homeId: "home-1",
            },
            boundProjectId: projectId,
            workspaceRoot: companyRoot,
            canonicalWorkspaceRoot: yield* fs.realPath(companyRoot),
          } as unknown as CompanyMode.CompanyModeActive;

          const companyLink = path.join(companyRoot, "linked.png");
          yield* fs.symlink(validPath, companyLink);
          const companyMarkdown = [
            `![Outside Personal Brain](${validPath})`,
            `![Linked Image](${companyLink})`,
            `![Inside Company Root](${insideCompanyImg})`,
          ].join("\n");

          const companyMedia = yield* extractMcpThreadMessageMedia({
            markdown: companyMarkdown,
            threadId,
            workspaceRoot: companyRoot,
          }).pipe(Effect.provide(shared), Effect.provide(CompanyMode.layerActive(companyActive)));
          expect(companyMedia).toHaveLength(1);
          expect(companyMedia[0]).toMatchObject({
            source: insideCompanyImg,
            alt: "Inside Company Root",
            mimeType: "image/jpeg",
            filename: "approved.jpg",
          });
        }),
      ),
  );

  it.live(
    "attaches media[] end-to-end through real OrchestratorMcpService + McpHttpServer t3_thread_read and t3_thread_wait (including truncated messages, interims, Tool.Strict encoding, and /api/assets HTTP fetch)",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const shared = yield* Layer.build(makeFullMcpTestLayer(makeClientScope("relay-1")));
          const fs = yield* FileSystem.FileSystem.pipe(Effect.provide(shared));
          const path = yield* Path.Path.pipe(Effect.provide(shared));
          const orchestrator = yield* Orchestrator.OrchestratorV2.pipe(Effect.provide(shared));
          const eventSink = yield* EventSink.EventSinkV2.pipe(Effect.provide(shared));

          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "atum-mcp-e2e-" });
          const brainDir = path.join(dir, "Atum Matrix Candidate", "brain", "conv-e2e");
          yield* fs.makeDirectory(brainDir, { recursive: true });

          const finalImagePath = path.join(brainDir, "eyewear_guide_1798342100132.jpg");
          const interimImagePath = path.join(brainDir, "draft_sketch.png");
          yield* fs.writeFile(finalImagePath, JPEG_BYTES);
          yield* fs.writeFile(interimImagePath, PNG_BYTES);

          const fullTruncatedAssistantText = `${"A".repeat(70_000)}\n\n![Final Guide](<${finalImagePath}>)`;
          const interimAssistantText = `Working sketch:\n![Draft Sketch](<${interimImagePath}>)`;
          const userTextWithImage = `Please inspect ![User Path](<${finalImagePath}>)`;
          const toolTextWithImage = `Command wrote ![Tool Output](<${finalImagePath}>)`;

          const userMsgId = MessageId.make("msg:user-0");
          const plainAssistantMsgId = MessageId.make("msg:assistant-plain-2");
          const interimAssistantMsgId = MessageId.make("msg:assistant-interim-3");
          const finalAssistantMsgId = MessageId.make("msg:assistant-truncated-4");

          yield* orchestrator
            .dispatch({
              type: "thread.create",
              commandId: CommandId.make("mcp-media:create-thread"),
              threadId,
              projectId,
              title: "Image Generation Thread",
              modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
              createdBy: "user",
              creationSource: "web",
            })
            .pipe(Effect.provide(shared));

          const completedRun: OrchestrationV2Run = {
            id: runId,
            threadId,
            ordinal: 1,
            providerInstanceId,
            modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
            providerThreadId: null,
            userMessageId: userMsgId,
            rootNodeId: null,
            activeAttemptId: null,
            status: "completed",
            requestedAt: occurredAt,
            startedAt: occurredAt,
            completedAt: occurredAt,
            checkpointId: null,
            contextHandoffId: null,
          };

          const makeMessage = (
            id: MessageId,
            role: "user" | "assistant",
            text: string,
          ): OrchestrationV2ConversationMessage => ({
            id,
            threadId,
            runId,
            nodeId: null,
            role,
            text,
            attachments: [],
            streaming: false,
            createdBy: role === "assistant" ? "agent" : "user",
            creationSource: "web",
            createdAt: occurredAt,
            updatedAt: occurredAt,
          });

          const turnItems: ReadonlyArray<OrchestrationV2TurnItem> = [
            {
              id: TurnItemId.make("item:user-0"),
              type: "user_message",
              threadId,
              runId,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 1,
              status: "completed",
              title: null,
              createdBy: "user",
              creationSource: "web",
              messageId: userMsgId,
              inputIntent: "turn_start",
              text: userTextWithImage,
              attachments: [],
              startedAt: occurredAt,
              completedAt: occurredAt,
              updatedAt: occurredAt,
            },
            {
              id: TurnItemId.make("item:cmd-1"),
              type: "command_execution",
              threadId,
              runId,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 2,
              status: "completed",
              title: "generate image",
              input: "generate",
              output: toolTextWithImage,
              startedAt: occurredAt,
              completedAt: occurredAt,
              updatedAt: occurredAt,
            },
            {
              id: TurnItemId.make("item:assistant-plain-2"),
              type: "assistant_message",
              threadId,
              runId,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 3,
              status: "completed",
              title: null,
              messageId: plainAssistantMsgId,
              text: "Plain text reply with no images.",
              streaming: false,
              phase: "commentary",
              startedAt: occurredAt,
              completedAt: occurredAt,
              updatedAt: occurredAt,
            },
            {
              id: TurnItemId.make("item:assistant-interim-3"),
              type: "assistant_message",
              threadId,
              runId,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 4,
              status: "completed",
              title: null,
              messageId: interimAssistantMsgId,
              text: interimAssistantText,
              streaming: false,
              phase: "commentary",
              startedAt: occurredAt,
              completedAt: occurredAt,
              updatedAt: occurredAt,
            },
            {
              id: TurnItemId.make("item:assistant-truncated-4"),
              type: "assistant_message",
              threadId,
              runId,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 5,
              status: "completed",
              title: null,
              messageId: finalAssistantMsgId,
              text: fullTruncatedAssistantText,
              streaming: false,
              phase: "final_answer",
              startedAt: occurredAt,
              completedAt: occurredAt,
              updatedAt: occurredAt,
            },
          ];

          yield* eventSink
            .write({
              events: [
                {
                  id: EventId.make("evt:run-1"),
                  type: "run.updated",
                  threadId,
                  driver,
                  providerInstanceId,
                  occurredAt,
                  payload: completedRun,
                },
                {
                  id: EventId.make("evt:msg-0"),
                  type: "message.updated",
                  threadId,
                  driver,
                  providerInstanceId,
                  occurredAt,
                  payload: makeMessage(userMsgId, "user", userTextWithImage),
                },
                {
                  id: EventId.make("evt:msg-2"),
                  type: "message.updated",
                  threadId,
                  driver,
                  providerInstanceId,
                  occurredAt,
                  payload: makeMessage(
                    plainAssistantMsgId,
                    "assistant",
                    "Plain text reply with no images.",
                  ),
                },
                {
                  id: EventId.make("evt:msg-3"),
                  type: "message.updated",
                  threadId,
                  driver,
                  providerInstanceId,
                  occurredAt,
                  payload: makeMessage(interimAssistantMsgId, "assistant", interimAssistantText),
                },
                {
                  id: EventId.make("evt:msg-4"),
                  type: "message.updated",
                  threadId,
                  driver,
                  providerInstanceId,
                  occurredAt,
                  payload: makeMessage(
                    finalAssistantMsgId,
                    "assistant",
                    fullTruncatedAssistantText,
                  ),
                },
                ...turnItems.map((item, idx) => ({
                  id: EventId.make(`evt:item-${idx}`),
                  type: "turn-item.updated" as const,
                  threadId,
                  driver,
                  providerInstanceId,
                  occurredAt,
                  payload: item,
                })),
              ],
            })
            .pipe(Effect.provide(shared));

          const fullHttpLayer = Layer.mergeAll(
            McpHttpServer.layerMcpTransport(McpHttpServer.layerOrchestratorToolkit, false),
            layerAssetRoute,
          );

          yield* HttpRouter.serve(fullHttpLayer, {
            disableListenLog: true,
            disableLogger: true,
          }).pipe(Layer.provide(Layer.succeedContext(shared)), Layer.build);

          const httpClient = yield* HttpClient.HttpClient;
          const headers = {
            accept: "application/json, text/event-stream",
            authorization: "Bearer relay-token",
          };
          const initResponse = yield* httpClient.post("/mcp", {
            headers,
            body: HttpBody.text(
              JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                method: "initialize",
                params: {
                  protocolVersion: "2025-06-18",
                  capabilities: {},
                  clientInfo: { name: "matrix-relay", version: "1.0.0" },
                },
              }),
              "application/json",
            ),
          });
          const sessionId = initResponse.headers["mcp-session-id"]!;

          const callTool = (id: number, name: string, args: Record<string, unknown>) =>
            httpClient
              .post("/mcp", {
                headers: {
                  ...headers,
                  "mcp-session-id": sessionId,
                  "mcp-protocol-version": "2025-06-18",
                },
                body: HttpBody.text(
                  JSON.stringify({
                    jsonrpc: "2.0",
                    id,
                    method: "tools/call",
                    params: { name, arguments: args },
                  }),
                  "application/json",
                ),
              })
              .pipe(
                Effect.flatMap((res) => res.text),
                Effect.map((text) => {
                  const message = text
                    .split("\n")
                    .filter((line) => line.startsWith("data: ") || line.startsWith("{"))
                    .map((line) => JSON.parse(line.replace(/^data: /u, "")) as { id?: number })
                    .find((entry) => entry.id === id) as {
                    result: {
                      isError?: boolean;
                      structuredContent?: Record<string, unknown>;
                      content: ReadonlyArray<{ text: string }>;
                    };
                  };
                  return message.result;
                }),
              );

          // 1. t3_thread_read (activity view, truncated at 200 chars): media[] on assistant messages only.
          const readCall = yield* callTool(2, "t3_thread_read", {
            threadId,
            view: "activity",
            maxCharsPerItem: 200,
          });
          expect(readCall.isError).toBe(false);
          const readPayload = readCall.structuredContent as {
            items: Array<Record<string, unknown> & { media?: Array<McpThreadMessageMedia> }>;
          };
          const byId = new Map(readPayload.items.map((entry) => [String(entry.itemId), entry]));
          expect("media" in byId.get("item:user-0")!).toBe(false);
          expect("media" in byId.get("item:cmd-1")!).toBe(false);
          expect("media" in byId.get("item:assistant-plain-2")!).toBe(false);
          expect(byId.get("item:assistant-interim-3")!.media).toHaveLength(1);
          expect(byId.get("item:assistant-interim-3")!.media![0]).toMatchObject({
            source: interimImagePath,
            alt: "Draft Sketch",
            mimeType: "image/png",
            sizeBytes: PNG_BYTES.byteLength,
            filename: "draft_sketch.png",
          });
          const truncatedReadItem = byId.get("item:assistant-truncated-4")!;
          expect(truncatedReadItem.textTruncated).toBe(true);
          expect(truncatedReadItem.media).toHaveLength(1);
          expect(truncatedReadItem.media![0]).toMatchObject({
            source: finalImagePath,
            alt: "Final Guide",
            mimeType: "image/jpeg",
            sizeBytes: JPEG_BYTES.byteLength,
            filename: "eyewear_guide_1798342100132.jpg",
          });

          // JSON text block must also preserve media[].
          const readTextJson = JSON.parse(readCall.content[0]!.text) as typeof readPayload;
          expect(
            readTextJson.items.find((entry) => entry.itemId === "item:assistant-truncated-4")!
              .media,
          ).toEqual(truncatedReadItem.media);

          // The last page may have no image syntax and no truncation flag.
          const offsetCall = yield* callTool(4, "t3_thread_read", {
            threadId,
            itemId: "item:assistant-truncated-4",
            textOffset: fullTruncatedAssistantText.length - 1,
          });
          const offsetPayload = offsetCall.structuredContent as typeof readPayload;
          expect(offsetPayload.items[0]?.textTruncated).toBe(false);
          expect(offsetPayload.items[0]?.text).toBe(")");
          expect(offsetPayload.items[0]?.media?.[0]?.source).toBe(finalImagePath);

          // 2. t3_thread_wait: finalMessage.media (from >64 KiB truncated text) + assistant interims[].media.
          const waitCall = yield* callTool(3, "t3_thread_wait", {
            threadId,
            runId,
            includeFinalMessage: true,
            includeInterims: true,
            wakeOnInterimAfterPosition: -1,
          });
          expect(waitCall.isError).toBe(false);
          const waitPayload = waitCall.structuredContent as {
            interims?: Array<Record<string, unknown> & { media?: Array<McpThreadMessageMedia> }>;
            finalMessage?: Record<string, unknown> & { media?: Array<McpThreadMessageMedia> };
          };
          const interimWithImage = waitPayload.interims?.find(
            (entry) => entry.itemId === "item:assistant-interim-3",
          );
          expect(interimWithImage?.media).toHaveLength(1);
          expect(interimWithImage?.media?.[0]).toMatchObject({
            source: interimImagePath,
            alt: "Draft Sketch",
            mimeType: "image/png",
            sizeBytes: PNG_BYTES.byteLength,
            filename: "draft_sketch.png",
          });
          expect(waitPayload.finalMessage?.textTruncated).toBe(true);
          expect(waitPayload.finalMessage?.media).toHaveLength(1);
          const finalMedia = waitPayload.finalMessage!.media![0]!;
          expect(finalMedia).toMatchObject({
            source: finalImagePath,
            alt: "Final Guide",
            mimeType: "image/jpeg",
            sizeBytes: JPEG_BYTES.byteLength,
            filename: "eyewear_guide_1798342100132.jpg",
          });

          // 3. End-to-end HTTP GET on the minted relativeUrl with ZERO cookie or auth header.
          const assetResponse = yield* httpClient.get(finalMedia.relativeUrl);
          expect(assetResponse.status).toBe(200);
          expect(assetResponse.headers["content-type"]).toBe("image/jpeg");
          expect(assetResponse.headers["x-content-type-options"]).toBe("nosniff");
          expect(new Uint8Array(yield* assetResponse.arrayBuffer)).toEqual(JPEG_BYTES);
        }),
      ).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );
});
