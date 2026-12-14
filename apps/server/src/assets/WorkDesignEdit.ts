/**
 * The `file-edit` render intent (plan 6.3 G-2 to G-5, G-8): the preview's signed URL plus a grant
 * the asset signer made over that token and entry path. Only `.html`/`.htm` page previews
 * qualify, so SVG never receives the bridge; relative resources keep resolving under the grant.
 */
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Base64Url from "effect/encoding/Base64Url";
import {
  buildWorkDesignEditDocument,
  isWorkDesignHtmlPath,
  WORK_DESIGN_EDIT_MAX_BYTES,
  workDesignEditCsp,
  workDesignEditGrantPayload,
} from "@t3tools/shared/workDesignEdit";

import { ASSET_ROUTE_PREFIX, readMcpAppHtml, resolveAsset } from "./AssetAccess.ts";
import * as AssetSigner from "./AssetSigner.ts";
import * as NativeAppIconResolver from "./NativeAppIconResolver.ts";

export type WorkDesignEditRefusal = "not_editable" | "too_large" | "not_utf8" | "unavailable";

/** The token and (still encoded) entry path of a signed asset URL, absolute or root-relative. */
export function parseWorkDesignAssetSrc(
  src: string,
): { readonly token: string; readonly encodedPath: string } | null {
  if (!URL.canParse(src, "http://work.invalid")) return null;
  const pathname = new URL(src, "http://work.invalid").pathname;
  if (!pathname.startsWith(`${ASSET_ROUTE_PREFIX}/`)) return null;
  const suffix = pathname.slice(`${ASSET_ROUTE_PREFIX}/`.length);
  const separator = suffix.indexOf("/");
  if (separator <= 0 || separator === suffix.length - 1) return null;
  return { token: suffix.slice(0, separator), encodedPath: suffix.slice(separator + 1) };
}

function decodePath(encodedPath: string): string | null {
  try {
    return decodeURIComponent(encodedPath);
  } catch {
    return null;
  }
}

/** A signed workspace page preview of an `.html`/`.htm` file, or null. */
const resolveEditableDesign = Effect.fn("WorkDesignEdit.resolveEditableDesign")(function* (
  token: string,
  encodedPath: string,
) {
  const decoded = decodePath(encodedPath);
  if (decoded === null || !isWorkDesignHtmlPath(decoded)) return null;
  // A design is a workspace page, never a native app icon; that resolver is not consulted.
  const asset = yield* resolveAsset(token, encodedPath).pipe(
    Effect.provideService(NativeAppIconResolver.NativeAppIconResolver, {
      resolve: () => Effect.succeed(null),
    }),
  );
  if (
    asset === null ||
    asset.kind !== "file" ||
    !("renderIntent" in asset) ||
    asset.renderIntent !== "file-preview" ||
    ("download" in asset && asset.download === true) ||
    !isWorkDesignHtmlPath(asset.path)
  ) {
    return null;
  }
  return { path: asset.path, decoded };
});

type DesignSource =
  | {
      readonly ok: true;
      readonly bytes: Uint8Array;
      readonly text: string;
      readonly sha256: string;
    }
  | { readonly ok: false; readonly refusal: WorkDesignEditRefusal };

const readDesignSource = Effect.fn("WorkDesignEdit.readDesignSource")(function* (path: string) {
  const bytes = yield* readMcpAppHtml(path).pipe(Effect.orElseSucceed(() => undefined));
  if (bytes === undefined) return { ok: false, refusal: "unavailable" } satisfies DesignSource;
  if (bytes === null || bytes.byteLength > WORK_DESIGN_EDIT_MAX_BYTES) {
    return { ok: false, refusal: "too_large" } satisfies DesignSource;
  }
  // ignoreBOM keeps a byte order mark in the text, so the text is the file's exact bytes.
  const text = yield* Effect.try({
    try: () => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
    catch: () => null,
  }).pipe(Effect.orElseSucceed(() => null));
  if (text === null) return { ok: false, refusal: "not_utf8" } satisfies DesignSource;
  const digest = yield* Digest.Digest;
  const sha256 = yield* digest.digestHex(Digest.sha256, bytes);
  return { ok: true, bytes, text, sha256 } satisfies DesignSource;
});

/**
 * `work.design.editGrant`: the grant that turns this preview URL into its edit rendering, and the
 * exact bytes (with their hash) the host binds every edit to.
 */
export const mintWorkDesignEditGrant = Effect.fn("WorkDesignEdit.mintWorkDesignEditGrant")(
  function* (src: string) {
    const parsed = parseWorkDesignAssetSrc(src);
    if (parsed === null) return { ok: false as const, refusal: "not_editable" as const };
    const design = yield* resolveEditableDesign(parsed.token, parsed.encodedPath);
    if (design === null) return { ok: false as const, refusal: "not_editable" as const };
    const source = yield* readDesignSource(design.path);
    if (!source.ok) return source;
    const signer = yield* AssetSigner.AssetSigner;
    const grant = yield* signer
      .sign(workDesignEditGrantPayload(parsed.token, design.decoded))
      .pipe(Effect.orElseSucceed(() => null));
    if (grant === null) return { ok: false as const, refusal: "unavailable" as const };
    return {
      ok: true as const,
      grant,
      sourceSha256: source.sha256,
      contentsBase64: Base64.encode(source.bytes),
    };
  },
);

/**
 * The `file-edit` response for the asset route, or null when the grant, the token or the file
 * does not qualify (the route then answers 404, never the preview).
 */
export const workDesignEditResponse = Effect.fn("WorkDesignEdit.workDesignEditResponse")(
  function* (input: {
    readonly token: string;
    readonly encodedPath: string;
    readonly grant: string;
  }) {
    const decoded = decodePath(input.encodedPath);
    if (decoded === null) return null;
    const signer = yield* AssetSigner.AssetSigner;
    const granted = yield* signer
      .verify(workDesignEditGrantPayload(input.token, decoded), input.grant)
      .pipe(Effect.orElseSucceed(() => false));
    if (!granted) return null;
    const design = yield* resolveEditableDesign(input.token, input.encodedPath);
    if (design === null) return null;
    const source = yield* readDesignSource(design.path);
    if (!source.ok) return { status: source.refusal === "too_large" ? 413 : 422 } as const;
    // A fresh nonce per response; only the injected relay and bridge carry it.
    const nonce = Base64Url.encode(SecureRandom.randomBytesUnsafe(18));
    const body = new TextEncoder().encode(
      buildWorkDesignEditDocument({ source: source.text, sourceSha256: source.sha256, nonce }),
    );
    return {
      status: 200,
      body,
      sourceSha256: source.sha256,
      headers: {
        "Cache-Control": "private, no-store",
        "Content-Security-Policy": workDesignEditCsp(nonce),
        "Content-Type": "text/html; charset=utf-8",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
      },
    } as const;
  },
);
