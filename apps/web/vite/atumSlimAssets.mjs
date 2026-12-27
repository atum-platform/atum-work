import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const webSrc = NodePath.resolve(NodeURL.fileURLToPath(new URL("../src", import.meta.url)));

const DEVICE_MODELS_PATH = NodePath.join(webSrc, "components/device/deviceModels.ts");
const READ_ALOUD_MATH_PATH = NodePath.join(webSrc, "speech/readAloudMath.ts");
const BROWSER_AUTH_SHELL_PATH = NodePath.join(
  webSrc,
  "components/clerk/BrowserManagedAuthShell.tsx",
);
const ELECTRON_AUTH_SHELL_PATH = NodePath.join(
  webSrc,
  "components/clerk/ElectronManagedAuthShell.tsx",
);

const VIRTUAL_DEVICE_MODELS = "\0atum-slim-device-models";
const VIRTUAL_DEVICE_VIEWER_STUB = "\0atum-slim-device-viewer";
const VIRTUAL_READ_ALOUD_MATH = "\0atum-slim-read-aloud-math";
const VIRTUAL_DEAD_CLERK = "\0atum-slim-dead-clerk";
const VIRTUAL_DEAD_AUTH_SHELL = "\0atum-slim-dead-auth-shell";

const DEAD_CLERK_PACKAGES = new Set([
  "@clerk/clerk-js",
  "@clerk/electron",
  "@clerk/electron/passkeys",
  "@clerk/electron/react",
]);

const DEVICE_VIEWER_PACKAGES = new Set([
  "@t3tools/client-runtime/device/phone-viewer",
  "@t3tools/client-runtime/device/duo-viewer",
]);

const stripQuery = (id) => {
  const queryIndex = id.indexOf("?");
  return queryIndex === -1 ? id : id.slice(0, queryIndex);
};

/**
 * Strips legacy `.woff` and `.ttf` `@font-face` fallbacks from KaTeX CSS in modern Work builds,
 * keeping `.woff2` only (~500 KB saved in client assets with zero loss on Chromium/WebKit).
 */
export function stripLegacyKatexFontRules(css) {
  return css
    .replace(/,?\s*url\([^)]*KaTeX_[^)]+\.woff\)\s*format\(["']woff["']\)/giu, "")
    .replace(/,?\s*url\([^)]*KaTeX_[^)]+\.ttf\)\s*format\(["']truetype["']\)/giu, "");
}

function transformBetterOfficeSlim(code, id) {
  const cleanId = stripQuery(id);
  if (/[/\\]@betteroffice[/\\](?:pptx|xlsx)[/\\]dist[/\\]/.test(cleanId)) {
    if (code.includes("pptx_wasm_lean_bg.wasm") || code.includes("xlsx_wasm_lean_bg.wasm")) {
      return {
        code: code
          .replaceAll("pptx_wasm_lean_bg.wasm", "pptx_wasm_bg.wasm")
          .replaceAll("xlsx_wasm_lean_bg.wasm", "xlsx_wasm_bg.wasm"),
        map: null,
      };
    }
  }
  return null;
}

/**
 * Worker-bundle slimming for `VITE_ATUM_WORK_BUILD=1` production builds: rewrites redundant
 * BetterOffice `*_wasm_lean_bg.wasm` URLs to their full counterparts.
 */
export function atumSlimAssetsWorkerPlugin() {
  let isBuild = false;
  return {
    name: "atum-slim-assets-worker",
    configResolved(config) {
      isBuild = config.command === "build";
    },
    resolveId(source) {
      if (isBuild && source.startsWith("pdfjs-dist/legacy")) {
        throw new Error(
          `Atum Work slim build forbids importing legacy pdfjs build: "${source}". Use "pdfjs-dist" instead.`,
        );
      }
      return null;
    },
    transform(code, id) {
      if (!isBuild) return null;
      return transformBetterOfficeSlim(code, id);
    },
  };
}

// Drops 3D device models/Three.js, lean BetterOffice WASMs, KaTeX legacy .ttf/.woff fonts,
// pdfjs-dist/legacy imports, and dead Clerk/SRE mathmaps in Work builds.
export function atumSlimAssetsPlugin() {
  let isBuild = false;
  return {
    name: "atum-slim-assets",
    enforce: "pre",
    configResolved(config) {
      isBuild = config.command === "build";
    },
    async resolveId(source, importer, options) {
      if (!isBuild || !importer) return null;
      if (source.startsWith("pdfjs-dist/legacy")) {
        throw new Error(
          `Atum Work slim build forbids importing legacy pdfjs build: "${source}". Use "pdfjs-dist" instead.`,
        );
      }
      if (DEVICE_VIEWER_PACKAGES.has(source)) {
        return VIRTUAL_DEVICE_VIEWER_STUB;
      }
      if (DEAD_CLERK_PACKAGES.has(source)) {
        return VIRTUAL_DEAD_CLERK;
      }
      if (
        source.includes("deviceModels") ||
        source.includes("readAloudMath") ||
        source.includes("BrowserManagedAuthShell") ||
        source.includes("ElectronManagedAuthShell")
      ) {
        const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
        if (!resolved) return null;
        const cleanId = NodePath.resolve(stripQuery(resolved.id));
        if (cleanId === DEVICE_MODELS_PATH) return VIRTUAL_DEVICE_MODELS;
        if (cleanId === READ_ALOUD_MATH_PATH) return VIRTUAL_READ_ALOUD_MATH;
        if (cleanId === BROWSER_AUTH_SHELL_PATH || cleanId === ELECTRON_AUTH_SHELL_PATH) {
          return VIRTUAL_DEAD_AUTH_SHELL;
        }
      }
      return null;
    },
    load(id) {
      if (id === VIRTUAL_DEVICE_MODELS) {
        return "export function deviceModel() { return null; }\nexport function deviceKeyboard() { return null; }\n";
      }
      if (id === VIRTUAL_DEVICE_VIEWER_STUB) {
        return 'export function createPhoneViewer() { throw new Error("3D device viewer disabled in Atum Work"); }\nexport function createDuoViewer() { throw new Error("3D device viewer disabled in Atum Work"); }\n';
      }
      if (id === VIRTUAL_READ_ALOUD_MATH) {
        return "export function prepareReadAloudMath() { return undefined; }\n";
      }
      if (id === VIRTUAL_DEAD_CLERK) {
        return "export const passkeys = undefined;\nexport function ClerkProvider({ children }) { return children ?? null; }\nexport default {};\n";
      }
      if (id === VIRTUAL_DEAD_AUTH_SHELL) {
        return "export default function DisabledManagedAuthShell({ children }) { return children ?? null; }\n";
      }
      return null;
    },
    transform(code, id) {
      if (!isBuild) return null;
      const cleanId = stripQuery(id);
      if (/[/\\]katex[/\\].*\.css$/i.test(cleanId)) {
        const stripped = stripLegacyKatexFontRules(code);
        if (stripped !== code) {
          return { code: stripped, map: null };
        }
      }
      return transformBetterOfficeSlim(code, id);
    },
  };
}
