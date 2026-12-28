// Atum Work graft Metro Babel transformer: upstream's transformer, after `brandSource.cjs` has
// rebranded product copy (REQ-T3-MOBILE-UI-ASSIMILATION-01). `metro.config.atum.js` installs it and
// writes `.generated/atum/upstreamBabelTransformer.cjs`, which points at the transformer upstream's
// config chose, so workers load the same chain without passing closures across processes.
"use strict";

const crypto = require("node:crypto");
const path = require("node:path");

const { atumBrandCacheKey, rebrandSource } = require("./brandSource.cjs");

const UPSTREAM_POINTER = path.resolve(
  __dirname,
  "../../.generated/atum/upstreamBabelTransformer.cjs",
);

let upstream = null;
function upstreamTransformer() {
  upstream ??= require(UPSTREAM_POINTER);
  return upstream;
}

function transform(args) {
  // Metro hands workers paths relative to the project root.
  const filename = path.isAbsolute(args.filename)
    ? args.filename
    : path.resolve(args.options?.projectRoot ?? process.cwd(), args.filename);
  return upstreamTransformer().transform({ ...args, src: rebrandSource(filename, args.src) });
}

function getCacheKey(...args) {
  const base = upstreamTransformer().getCacheKey?.(...args) ?? "";
  return crypto.createHash("sha256").update(String(base)).update(atumBrandCacheKey()).digest("hex");
}

module.exports = { transform, getCacheKey, UPSTREAM_POINTER };
