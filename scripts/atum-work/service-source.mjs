// Source-only proof of the archive overlay. Never rewrite the checkout or install a job.
import * as NodeModule from "node:module";
import * as NodeURL from "node:url";
import * as NodePath from "node:path";
import { planWorkService } from "./service-overlay.mjs";

const writes = new Map();
planWorkService(NodePath.resolve(import.meta.dirname, "../.."), writes);
NodeModule.registerHooks({
  load(url, context, next) {
    const source = url.startsWith("file:") && writes.get(NodeURL.fileURLToPath(url))?.after;
    return source
      ? { source, format: "module-typescript", shortCircuit: true }
      : next(url, context);
  },
});
