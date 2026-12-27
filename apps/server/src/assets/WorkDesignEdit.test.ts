import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpPlatform from "@effect/platform-node/NodeHttpPlatform";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ThreadId } from "@t3tools/contracts";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import { FILE_PREVIEW_SCROLL_SCRIPT } from "@t3tools/shared/htmlRender";
import {
  OPEN_DESIGN_EDIT_BRIDGE_STYLE,
  stampWorkDesignSource,
  WORK_DESIGN_EDIT_MAX_BYTES,
  WORK_DESIGN_FILE_EDIT_INTENT,
  WORK_DESIGN_GRANT_PARAM,
  WORK_DESIGN_PREVIEW_CSP,
  WORK_DESIGN_RENDER_PARAM,
  workDesignEditGrantPayload,
} from "@t3tools/shared/workDesignEdit";
import { describe, expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { HttpRouter } from "effect/http";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { assetResponseHeaders, layerAssetRoute } from "../http.ts";
import { layerWorkDesignEditMiddleware } from "../atum/workHttpRoutes.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectFaviconResolver from "../project/ProjectFaviconResolver.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as T3ProjectFileLoader from "../project/T3ProjectFileLoader.ts";
import * as BuiltInDrivers from "../sourceControl/builtInDrivers.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import { issueAssetUrl } from "./AssetAccess.ts";
import * as AssetSigner from "./AssetSigner.ts";
import * as NativeAppIconResolver from "./NativeAppIconResolver.ts";
import { mintWorkDesignEditGrant, parseWorkDesignAssetSrc } from "./WorkDesignEdit.ts";
import * as WorkspacePreviewRevisions from "./WorkspacePreviewRevisions.ts";

const layerConfig = ServerConfig.ServerConfig.layerTest(process.cwd(), {
  prefix: "t3-work-design-edit-test-",
});

const layerTest = Layer.mergeAll(
  NodeHttpPlatform.layer,
  Layer.succeed(BuiltInDrivers.SourceControlDrivers, BuiltInDrivers.fromInstances([])),
  Layer.mock(Orchestrator.OrchestratorV2)({ getTurnItem: () => Effect.succeed(null) }),
  Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({}),
  layerConfig,
  WorkspacePaths.layer,
  ProjectFaviconResolver.layer.pipe(
    Layer.provide(WorkspacePaths.layer),
    Layer.provide(T3ProjectFileLoader.layer),
  ),
  NativeAppIconResolver.layer.pipe(Layer.provide(layerConfig)),
  AssetSigner.layer.pipe(
    Layer.provideMerge(ServerSecretStore.layer.pipe(Layer.provide(layerConfig))),
  ),
  WorkspacePreviewRevisions.layer,
).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

/** Fixture R (G-3): a hand-written page with a relative stylesheet and a relative image. */
const FIXTURE_R = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Spring Market</title>
<link rel="stylesheet" href="style.css">
<script>document.documentElement.dataset.pageScript = "ran";</script>
</head>
<body>
<main class="flyer">
<h1>Spring Market</h1>
<p class="lede">Fresh bread, flowers and music.</p>
<img src="img/stall.png" alt="Market stall">
<a href="https://example.com/market">Details</a>
</main>
</body>
</html>
`;
const ONE_PIXEL_PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD5sAAAAASUVORK5CYII=",
  ),
  (char) => char.charCodeAt(0),
);

const sha256Hex = (bytes: Uint8Array) =>
  Effect.gen(function* () {
    const digest = yield* Digest.Digest;
    return yield* digest.digestHex(Digest.sha256, bytes);
  });

const setup = Effect.gen(function* () {
  const clock = yield* Clock.Clock;
  const shared = yield* Layer.build(Layer.mergeAll(layerTest, Layer.succeed(Clock.Clock, clock)));
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const workspaceRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-work-design-" });
  yield* fs.writeFileString(path.join(workspaceRoot, "Spring Market.html"), FIXTURE_R);
  yield* fs.writeFileString(path.join(workspaceRoot, "style.css"), "h1{color:#0d4f6c}");
  yield* fs.makeDirectory(path.join(workspaceRoot, "img"));
  yield* fs.writeFile(path.join(workspaceRoot, "img", "stall.png"), ONE_PIXEL_PNG);
  yield* fs.writeFileString(
    path.join(workspaceRoot, "Logo.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>',
  );
  const issue = (name: string) =>
    issueAssetUrl({
      resource: { _tag: "workspace-file", threadId: ThreadId.make("thread-design"), path: name },
      workspaceRoot,
    }).pipe(Effect.provide(shared));
  const issueDraft = (name: string) =>
    issueAssetUrl({
      resource: { _tag: "draft-workspace-file", cwd: workspaceRoot, path: name },
      workspaceRoot,
    }).pipe(Effect.provide(shared));
  const { handler, dispose } = HttpRouter.toWebHandler(
    layerAssetRoute.pipe(
      Layer.provide(layerWorkDesignEditMiddleware),
      Layer.provideMerge(Layer.succeedContext(shared)),
    ),
    { disableLogger: true },
  );
  yield* Effect.addFinalizer(() => Effect.promise(dispose));
  const get = (url: string, init?: RequestInit) =>
    Effect.promise(() => handler(new Request(new URL(url, "http://localhost"), init)));
  const editUrl = (src: string, grant: string) =>
    `${src}?${WORK_DESIGN_RENDER_PARAM}=${WORK_DESIGN_FILE_EDIT_INTENT}&${WORK_DESIGN_GRANT_PARAM}=${encodeURIComponent(grant)}`;
  return { shared, fs, path, workspaceRoot, issue, issueDraft, get, editUrl };
});

const layerRun = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
const run = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.scoped(effect).pipe(Effect.provide(layerRun));

describe("Work design file-edit rendering (plan 6.3 G-2 to G-5, G-8)", () => {
  it.effect("serves stamped bytes with the bridge under a nonce-only script policy", () =>
    run(
      Effect.gen(function* () {
        const { shared, fs, path, workspaceRoot, issue, get, editUrl } = yield* setup;
        const page = path.join(workspaceRoot, "Spring Market.html");
        const before = yield* fs.readFile(page);
        const issued = yield* issue("Spring Market.html");
        const minted = yield* mintWorkDesignEditGrant(issued.relativeUrl).pipe(
          Effect.provide(shared),
        );
        expect(minted.ok).toBe(true);
        if (!minted.ok) return;
        expect(minted.sourceSha256).toBe(yield* sha256Hex(before));
        expect(atob(minted.contentsBase64)).toBe(FIXTURE_R);

        const response = yield* get(editUrl(issued.relativeUrl, minted.grant));
        expect(response.status).toBe(200);
        const csp = response.headers.get("content-security-policy")!;
        const nonce = /script-src 'nonce-([A-Za-z0-9_-]+)'/u.exec(csp)?.[1];
        expect(nonce).toBeDefined();
        expect(csp).toContain(
          `sandbox allow-scripts; script-src 'nonce-${nonce}'; object-src 'none'; base-uri 'none'; default-src 'none'`,
        );
        expect(csp).not.toContain("allow-same-origin");
        expect(response.headers.get("cache-control")).toBe("private, no-store");
        expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
        const body = yield* Effect.promise(() => response.text());
        // The nonce sits on the relay and the bridge only; the page's own script has none.
        expect(body.split(`nonce="${nonce}"`)).toHaveLength(3);
        expect(body).toMatch(new RegExp(`<script data-od-sandbox-shim nonce="${nonce}">`, "u"));
        expect(body).toMatch(new RegExp(`<script data-od-edit-bridge nonce="${nonce}">`, "u"));
        expect(body).toContain("<script>document.documentElement.dataset.pageScript");
        expect(body).toContain(OPEN_DESIGN_EDIT_BRIDGE_STYLE);
        expect(body).toContain(`"sourceSha256"`.slice(1, -1));
        expect(body).toContain(JSON.stringify(minted.sourceSha256));
        // Stamps come from the exact bytes served: the same pass as the shared stamper.
        const stamped = stampWorkDesignSource(FIXTURE_R);
        expect(stamped.stamps).toEqual(["path-0", "path-0-0", "path-0-1", "path-0-2", "path-0-3"]);
        expect(body).toContain('<h1 data-od-source-path="path-0-0">Spring Market</h1>');
        expect(body).toContain('<img data-od-source-path="path-0-2" src="img/stall.png"');
        expect(body).not.toContain(FILE_PREVIEW_SCROLL_SCRIPT);
        // The file on disk is never changed by being served.
        expect(yield* fs.readFile(page)).toEqual(before);

        const second = yield* get(editUrl(issued.relativeUrl, minted.grant));
        const secondNonce = /'nonce-([^']+)'/u.exec(
          second.headers.get("content-security-policy")!,
        )?.[1];
        expect(secondNonce).not.toBe(nonce);
        const head = yield* get(editUrl(issued.relativeUrl, minted.grant), { method: "HEAD" });
        expect(head.status).toBe(200);
        expect(yield* Effect.promise(() => head.text())).toBe("");
      }),
    ),
  );

  it.effect("keeps file-preview as it was and resolves relative resources under the grant", () =>
    run(
      Effect.gen(function* () {
        const { shared, issue, get, editUrl } = yield* setup;
        const issued = yield* issue("Spring Market.html");
        const preview = yield* get(issued.relativeUrl);
        expect(preview.status).toBe(200);
        expect(preview.headers.get("content-security-policy")).toBe(WORK_DESIGN_PREVIEW_CSP);
        expect(assetResponseHeaders("page.html")["Content-Security-Policy"]).toBe(
          WORK_DESIGN_PREVIEW_CSP,
        );
        const previewBody = yield* Effect.promise(() => preview.text());
        expect(previewBody).toBe(FIXTURE_R + FILE_PREVIEW_SCROLL_SCRIPT);
        expect(previewBody).not.toContain("data-od-");

        const minted = yield* mintWorkDesignEditGrant(issued.relativeUrl).pipe(
          Effect.provide(shared),
        );
        if (!minted.ok) throw new Error("expected a grant");
        const edit = new URL(editUrl(issued.relativeUrl, minted.grant), "http://localhost");
        // G-3: relative URLs drop the query and resolve beside the page, under the same token.
        for (const [relative, type] of [
          ["style.css", "text/css"],
          ["img/stall.png", "image/png"],
        ] as const) {
          const fromEdit = yield* get(new URL(relative, edit).toString());
          const fromPreview = yield* get(
            new URL(relative, new URL(issued.relativeUrl, "http://localhost")).toString(),
          );
          expect(fromEdit.status).toBe(200);
          expect(fromEdit.headers.get("content-type")).toBe(type);
          expect(new Uint8Array(yield* Effect.promise(() => fromEdit.arrayBuffer()))).toEqual(
            new Uint8Array(yield* Effect.promise(() => fromPreview.arrayBuffer())),
          );
        }
      }),
    ),
  );

  it.effect("serves a draft page, its relative assets and its signed edit frame", () =>
    run(
      Effect.gen(function* () {
        const { shared, issueDraft, get, editUrl } = yield* setup;
        const { relativeUrl } = yield* issueDraft("Spring Market.html");
        const preview = new URL(relativeUrl, "http://localhost");
        expect((yield* get(relativeUrl)).status).toBe(200);
        const minted = yield* mintWorkDesignEditGrant(relativeUrl).pipe(Effect.provide(shared));
        if (!minted.ok) throw new Error(minted.refusal);
        expect(atob(minted.contentsBase64)).toBe(FIXTURE_R);
        const edit = new URL(editUrl(relativeUrl, minted.grant), preview);
        const frame = yield* get(edit.href);
        expect(frame.status).toBe(200);
        expect(yield* Effect.promise(() => frame.text())).toContain("data-od-edit-bridge");
        for (const base of [preview, edit]) {
          for (const asset of ["style.css", "img/stall.png", "Logo.svg"]) {
            expect((yield* get(new URL(asset, base).href)).status).toBe(200);
          }
        }
        const error = yield* issueDraft("../outside.html").pipe(Effect.flip);
        expect(error._tag).toBe("AssetWorkspacePathValidationError");
      }),
    ),
  );

  it.effect.skipIf(!symlinksSupported)("never grants draft edits through an escaping link", () =>
    run(
      Effect.gen(function* () {
        const { shared, fs, path, workspaceRoot, issueDraft, get } = yield* setup;
        const outside = yield* fs.makeTempDirectoryScoped();
        yield* fs.writeFileString(path.join(outside, "page.html"), FIXTURE_R);
        yield* fs.writeFileString(path.join(outside, "style.css"), "body{}");
        yield* fs.symlink(outside, path.join(workspaceRoot, "linked"));
        const { relativeUrl } = yield* issueDraft("linked/page.html");
        const minted = yield* mintWorkDesignEditGrant(relativeUrl).pipe(Effect.provide(shared));
        expect(minted).toEqual({ ok: false, refusal: "not_editable" });
        const page = new URL(relativeUrl, "http://localhost");
        expect((yield* get(new URL("style.css", page).href)).status).toBe(404);
      }),
    ),
  );

  it.effect("refuses forged, missing and cross-token grants without falling back", () =>
    run(
      Effect.gen(function* () {
        const { shared, issue, get, editUrl } = yield* setup;
        const issued = yield* issue("Spring Market.html");
        const other = yield* issue("Logo.svg");
        const minted = yield* mintWorkDesignEditGrant(issued.relativeUrl).pipe(
          Effect.provide(shared),
        );
        if (!minted.ok) throw new Error("expected a grant");
        for (const url of [
          editUrl(issued.relativeUrl, ""),
          editUrl(issued.relativeUrl, `${minted.grant}x`),
          editUrl(issued.relativeUrl, "AAAA"),
          `${issued.relativeUrl}?${WORK_DESIGN_RENDER_PARAM}=${WORK_DESIGN_FILE_EDIT_INTENT}`,
        ]) {
          const response = yield* get(url);
          expect(response.status, url).toBe(404);
          expect(yield* Effect.promise(() => response.text())).not.toContain("data-od-");
        }
        // A grant is bound to its token and path.
        const otherToken = parseWorkDesignAssetSrc(other.relativeUrl)!.token;
        const crossed = yield* get(
          editUrl(`/api/assets/${otherToken}/Spring%20Market.html`, minted.grant),
        );
        expect(crossed.status).toBe(404);
      }),
    ),
  );

  it.effect("keeps SVG view-only: no grant, and no bridge even under a signed grant", () =>
    run(
      Effect.gen(function* () {
        const { shared, issue, get, editUrl } = yield* setup;
        const svg = yield* issue("Logo.svg");
        const refused = yield* mintWorkDesignEditGrant(svg.relativeUrl).pipe(
          Effect.provide(shared),
        );
        expect(refused).toEqual({ ok: false, refusal: "not_editable" });
        const { token } = parseWorkDesignAssetSrc(svg.relativeUrl)!;
        const forged = yield* Effect.gen(function* () {
          const signer = yield* AssetSigner.AssetSigner;
          return yield* signer.sign(workDesignEditGrantPayload(token, "Logo.svg"));
        }).pipe(Effect.provide(shared));
        const response = yield* get(editUrl(svg.relativeUrl, forged));
        expect(response.status).toBe(404);
        const preview = yield* get(svg.relativeUrl);
        expect(preview.headers.get("content-security-policy")).toBe(
          "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        );
        expect(yield* Effect.promise(() => preview.text())).not.toContain("data-od-edit-bridge");
      }),
    ),
  );

  it.effect("refuses pages it cannot bind exactly: oversized and non-UTF-8", () =>
    run(
      Effect.gen(function* () {
        const { shared, fs, path, workspaceRoot, issue } = yield* setup;
        yield* fs.writeFileString(
          path.join(workspaceRoot, "Large.html"),
          `<p>${"x".repeat(WORK_DESIGN_EDIT_MAX_BYTES)}</p>`,
        );
        yield* fs.writeFile(
          path.join(workspaceRoot, "Latin1.html"),
          Uint8Array.from([0x3c, 0x70, 0x3e, 0xe9, 0x3c, 0x2f, 0x70, 0x3e]),
        );
        for (const [name, refusal] of [
          ["Large.html", "too_large"],
          ["Latin1.html", "not_utf8"],
        ] as const) {
          const issued = yield* issue(name);
          const result = yield* mintWorkDesignEditGrant(issued.relativeUrl).pipe(
            Effect.provide(shared),
          );
          expect(result).toEqual({ ok: false, refusal });
        }
        expect(
          yield* mintWorkDesignEditGrant("https://example.com/not-an-asset").pipe(
            Effect.provide(shared),
          ),
        ).toEqual({ ok: false, refusal: "not_editable" });
      }),
    ),
  );
});
