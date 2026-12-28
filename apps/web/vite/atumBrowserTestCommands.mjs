import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Requests the Docs studio browser test refused (see `blockExternalNetwork`).
// One guard per browser context: test files run side by side in separate contexts.
const networkGuards = new WeakMap();
// The design studio's test "server": per-context responses for `/__design/**` (see `designServe`).
const designRoutes = new WeakMap();

export const atumPresentationWorkerPlugin = {
  name: "atum-presentation-worker-test-imports",
  transform(code, id) {
    if (!id.includes("/office/presentation.worker.ts?")) return;
    // Vitest installs this helper in the worker body. Static dependencies already use
    // dynamic imports during initialization, so it must run before those imports.
    return `import "data:text/javascript,globalThis.__vitest_browser_runner__={wrapDynamicImport:(f,s)=>f(s)}";\n${code}`;
  },
};

export const atumBrowserOptimizeDepsInclude = [
  "saxes",
  "@noble/ciphers/aes.js",
  "@noble/hashes/hmac.js",
  "@noble/hashes/legacy.js",
  "@noble/hashes/pbkdf2.js",
  "@noble/hashes/sha2.js",
  "@noble/hashes/utils.js",
  "@betteroffice/docx/editor",
  "@betteroffice/docx-react",
  "@betteroffice/docx/layout",
  "@betteroffice/docx/layout/render",
  "@betteroffice/docx/yrs",
  "@betteroffice/fonts",
  "@betteroffice/pptx",
  "@betteroffice/pptx-i18n",
  "@betteroffice/pptx-react",
  "@betteroffice/xlsx",
  "@betteroffice/xlsx/headless",
  "@betteroffice/xlsx-react",
  "fast-xml-parser",
  "parse5",
  "entities",
  "dompurify",
  "jszip",
  "pdfjs-dist",
  "sql.js",
  "tiff",
];

const loadBetterOfficeAgents = async () => {
  const serverRequire = createRequire(new URL("../../server/package.json", import.meta.url));
  return await import(pathToFileURL(serverRequire.resolve("@betteroffice/agents")).href);
};

export const atumBrowserTestCommands = {
  // A pointer drag in steps, for canvas gestures (moving a slide shape).
  pointerMove: async ({ page }, x, y) => {
    await page.mouse.move(x, y, { steps: 8 });
  },
  // Work studio offline proof (plan 6.1 BO-3): refuses every request that would leave the
  // test server, workers included, and lists what was refused.
  blockExternalNetwork: async ({ page }) => {
    const origin = new URL(page.url()).origin;
    const context = page.context();
    const existing = networkGuards.get(context);
    if (existing) {
      existing.external.length = 0;
      existing.local.length = 0;
      return;
    }
    const guard = { external: [], local: [] };
    networkGuards.set(context, guard);
    await context.route("**/*", (route) => {
      const url = route.request().url();
      if (new URL(url).origin === origin || /^(data|blob):/u.test(url)) {
        guard.local.push(url.slice(origin.length));
        return route.fallback();
      }
      guard.external.push(url);
      return route.abort("blockedbyclient");
    });
  },
  externalNetworkRequests: async ({ page }) => [
    ...(networkGuards.get(page.context())?.external ?? []),
  ],
  localNetworkRequests: async ({ page }) => [
    ...(networkGuards.get(page.context())?.local ?? []),
  ],
  officeVerifyDocx: async (_context, base64) => {
    const agents = await loadBetterOfficeAgents();
    const document = await agents.openDocx(new Uint8Array(Buffer.from(base64, "base64")));
    return JSON.parse(JSON.stringify(await document.verify()));
  },
  officeVerifyXlsx: async (_context, base64, refs = []) => {
    const agents = await loadBetterOfficeAgents();
    const workbook = await agents.openXlsx(new Uint8Array(Buffer.from(base64, "base64")));
    return JSON.parse(
      JSON.stringify({
        verify: await workbook.verify(),
        sheets: workbook.list(),
        reads: refs.map((ref) => workbook.readCells(ref)),
      }),
    );
  },
  officeVerifyPptx: async (_context, base64) => {
    const agents = await loadBetterOfficeAgents();
    const deck = await agents.openPptx(new Uint8Array(Buffer.from(base64, "base64")));
    const reopened = await agents.openPptx(await deck.export());
    return JSON.parse(
      JSON.stringify({
        verify: typeof deck.verify === "function" ? await deck.verify() : null,
        slides: deck.overview().slides,
        outline: deck.outline(),
        reopenedSlides: reopened.overview().slides,
      }),
    );
  },
  designServe: async ({ page }, routes) => {
    const context = page.context();
    let table = designRoutes.get(context);
    if (!table) {
      table = new Map();
      designRoutes.set(context, table);
      const served = table;
      await context.route("**/__design/**", (route) => {
        const url = new URL(route.request().url());
        const response = served.get(url.pathname + url.search) ?? served.get(url.pathname);
        if (!response) return route.fulfill({ status: 404, body: "" });
        return route.fulfill({
          status: response.status,
          headers: response.headers,
          body: Buffer.from(response.bodyBase64, "base64"),
        });
      });
    }
    table.clear();
    for (const [path, response] of Object.entries(routes)) table.set(path, response);
  },
  designFrame: async ({ page }, match, action) => {
    const frame = page.frames().find((candidate) => candidate.url().includes(match));
    if (!frame) throw new Error(`No frame matches ${match}`);
    if (action.kind === "click") {
      await frame.click(action.selector);
      return null;
    }
    if (action.kind === "press") {
      await page.keyboard.press(action.key);
      return null;
    }
    return await frame.evaluate(action.expression);
  },
  designFrameUrls: async ({ page }) => page.frames().map((frame) => frame.url()),
  desktopDesignGate: async (_context, base64, format) => {
    const dir = mkdtempSync(join(tmpdir(), "work-design-gate-"));
    try {
      const file = join(dir, `Design.${format}`);
      writeFileSync(file, Buffer.from(base64, "base64"));
      const runner = fileURLToPath(
        new URL("../test/fixtures/design/run-desktop-gate.py", import.meta.url),
      );
      return execFileSync("python3", [runner, file, format], { encoding: "utf8" }).trim();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  insertText: async ({ page }, text) => {
    await page.keyboard.insertText(text);
  },
};
