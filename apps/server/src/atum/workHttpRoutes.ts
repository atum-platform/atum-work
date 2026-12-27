import {
  WORK_DESIGN_FILE_EDIT_INTENT,
  WORK_DESIGN_GRANT_PARAM,
  WORK_DESIGN_RENDER_PARAM,
} from "@t3tools/shared/workDesignEdit";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpMiddleware from "effect/http/HttpMiddleware";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { ASSET_ROUTE_PREFIX } from "../assets/AssetAccess.ts";
import { workDesignEditResponse } from "../assets/WorkDesignEdit.ts";
import * as ServerConfig from "../config.ts";
import {
  browserApiCorsAllowedHeaders,
  browserApiCorsAllowedMethods,
  browserApiCorsExposedHeaders,
  DESKTOP_RENDERER_ORIGINS,
  MCP_HTTP_PATH,
} from "../httpCors.ts";
import { WORK_AGENT_MCP_PATH } from "../mcp/WorkToolView.ts";
import { requestUrl } from "../requestUrl.ts";

const bytesOrHeadResponse = (
  body: Uint8Array,
  headers: Record<string, string>,
  method: "GET" | "HEAD",
) =>
  method === "HEAD"
    ? HttpServerResponse.stream(Stream.empty, {
        status: 200,
        headers,
        contentLength: body.byteLength,
      })
    : HttpServerResponse.uint8Array(body, { headers });

/**
 * Intercepts signed asset requests carrying `?render=work-design-edit` before
 * upstream `ServerHttp.layerAssetRoute` runs, keeping `apps/server/src/http.ts`
 * untouched upstream.
 */
export const layerWorkDesignEditMiddleware = HttpRouter.middleware(
  (httpEffect) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      if (request.method !== "GET" && request.method !== "HEAD") {
        return yield* httpEffect;
      }
      const url = requestUrl(request);
      if (
        Option.isNone(url) ||
        !url.value.pathname.startsWith(`${ASSET_ROUTE_PREFIX}/`) ||
        url.value.searchParams.get(WORK_DESIGN_RENDER_PARAM) !== WORK_DESIGN_FILE_EDIT_INTENT
      ) {
        return yield* httpEffect;
      }
      const suffix = url.value.pathname.slice(`${ASSET_ROUTE_PREFIX}/`.length);
      const separatorIndex = suffix.indexOf("/");
      if (separatorIndex <= 0) {
        return HttpServerResponse.text("Not Found", { status: 404 });
      }
      const edit = yield* workDesignEditResponse({
        token: suffix.slice(0, separatorIndex),
        encodedPath: suffix.slice(separatorIndex + 1),
        grant: url.value.searchParams.get(WORK_DESIGN_GRANT_PARAM) ?? "",
      }).pipe(Effect.orElseSucceed(() => ({ status: 500 }) as const));
      if (edit === null) return HttpServerResponse.text("Not Found", { status: 404 });
      if (edit.status !== 200) return HttpServerResponse.empty({ status: edit.status });
      return bytesOrHeadResponse(
        edit.body,
        { ...edit.headers },
        request.method === "HEAD" ? "HEAD" : "GET",
      );
    }),
  { global: true },
);

function withVaryOrigin(
  response: HttpServerResponse.HttpServerResponse,
): HttpServerResponse.HttpServerResponse {
  const existing = response.headers.vary;
  if (
    existing !== undefined &&
    existing.split(",").some((token) => token.trim().toLowerCase() === "origin")
  ) {
    return response;
  }
  return HttpServerResponse.setHeader(
    response,
    "vary",
    existing ? `${existing}, Origin` : "Origin",
  );
}

/**
 * Browser API CORS middleware that matches upstream `ServerHttp.layerBrowserApiCors`
 * while also exempting Atum's `/mcp/agent` route.
 */
export const layerWorkBrowserApiCors = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const devOrigin = config.devUrl?.origin;
    const wildcardCors = HttpMiddleware.cors({
      allowedMethods: browserApiCorsAllowedMethods,
      allowedHeaders: browserApiCorsAllowedHeaders,
      exposedHeaders: browserApiCorsExposedHeaders,
      maxAge: 600,
    });
    const devCors = devOrigin
      ? HttpMiddleware.cors({
          allowedOrigins: [devOrigin, ...DESKTOP_RENDERER_ORIGINS, ...config.devAllowedOrigins],
          credentials: true,
          allowedMethods: browserApiCorsAllowedMethods,
          allowedHeaders: browserApiCorsAllowedHeaders,
          exposedHeaders: browserApiCorsExposedHeaders,
          maxAge: 600,
        })
      : undefined;
    return HttpRouter.middleware(
      (httpEffect) => {
        const withWildcardCors = wildcardCors(httpEffect);
        const withDevCors = devCors ? devCors(httpEffect) : undefined;
        return Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) => {
          const path = request.url.split("?", 1)[0];
          if (
            path === MCP_HTTP_PATH ||
            path === WORK_AGENT_MCP_PATH ||
            path?.startsWith(`${MCP_HTTP_PATH}/up/`)
          ) {
            return httpEffect;
          }
          if (!withDevCors) return withWildcardCors;
          if (request.headers.origin !== undefined) return withDevCors;
          if (request.method === "OPTIONS") {
            return Effect.map(withWildcardCors, withVaryOrigin);
          }
          return HttpEffect.appendPreResponseHandler((_request, response) =>
            Effect.succeed(withVaryOrigin(response)),
          ).pipe(Effect.andThen(withWildcardCors));
        });
      },
      { global: true },
    );
  }),
);
