// Atum Work graft Metro config (plan §3.1): upstream's config plus the alias resolver from
// `src/atum/graftAliases.cjs`. Expo ignores `--config` for `export:embed`, so build-apple.mjs
// stages it through a `metro.config.js` shim (or set EXPO_OVERRIDE_METRO_CONFIG).
const fs = require("node:fs");
const path = require("node:path");

const { createAtumResolveRequest } = require("./src/atum/graftAliases.cjs");
const {
  loadGraftLicenseEntries,
  serializeLicenseManifest,
} = require("./src/atum/paymentHosts.cjs");

// When staged, upstream's config is moved aside so the shim can take its name.
const upstreamConfigPath = fs.existsSync(path.join(__dirname, "metro.config.upstream.js"))
  ? "./metro.config.upstream.js"
  : "./metro.config.js";

async function withAtumGraft(config) {
  // Remove two banned shorthand names, keeping the rest of GitHub's emoji table and its license.
  const aliases = fs
    .readFileSync(
      path.resolve(__dirname, "../../packages/client-runtime/src/githubEmojiAliases.ts"),
      "utf8",
    )
    .replace(/^gift(?:_heart)? .*\n/gm, "");
  const generated = path.join(__dirname, ".generated/atum/githubEmojiAliases.ts");
  fs.mkdirSync(path.dirname(generated), { recursive: true });
  if (!fs.existsSync(generated) || fs.readFileSync(generated, "utf8") !== aliases)
    fs.writeFileSync(generated, aliases);
  // Extract only the navigation helpers. Never load upstream URL intake, even transitively.
  const linking = fs.readFileSync(path.join(__dirname, "src/lib/appLinking.ts"), "utf8");
  const start = linking.indexOf("export const FILE_PATH_LINK_PARAM");
  if (start < 0) throw new Error("Upstream appLinking helpers changed");
  const helpers = linking.slice(start);
  const helperPath = path.join(path.dirname(generated), "navigationHelpers.ts");
  if (!fs.existsSync(helperPath) || fs.readFileSync(helperPath, "utf8") !== helpers)
    fs.writeFileSync(helperPath, helpers);
  // Upstream has just written its license manifest. Append the graft-only custom notices without
  // re-walking production dependencies, suppress payment-host `sourceUrl`s to `null`, and fail
  // the build if any payment host appears elsewhere.
  const licensesSource = path.join(__dirname, ".generated/third-party-licenses/index.js");
  const licensesPrefix = "module.exports = ";
  const upstreamLicenses = fs.readFileSync(licensesSource, "utf8");
  if (!upstreamLicenses.startsWith(licensesPrefix))
    throw new Error("Upstream third-party license manifest format changed");
  const manifest = JSON.parse(upstreamLicenses.slice(licensesPrefix.length).replace(/;\s*$/, ""));
  const extraEntries = await loadGraftLicenseEntries(path.resolve(__dirname, "../.."));
  const licenseJson = serializeLicenseManifest({
    ...manifest,
    entries: [...manifest.entries, ...extraEntries],
  });
  const licensesRoot = path.join(path.dirname(generated), "third-party-licenses");
  fs.mkdirSync(licensesRoot, { recursive: true });
  for (const [file, contents] of [
    ["index.js", `${licensesPrefix}${licenseJson};\n`],
    ["package.json", '{"main":"index.js"}\n'],
  ]) {
    const target = path.join(licensesRoot, file);
    if (!fs.existsSync(target) || fs.readFileSync(target, "utf8") !== contents)
      fs.writeFileSync(target, contents);
  }
  // Product copy is rebranded before Babel (src/atum/brandSource.cjs, Desktop's brand tokens).
  // Workers load upstream's transformer through a generated pointer, so the chain survives forks.
  const upstreamBabelTransformer = config.transformer?.babelTransformerPath;
  if (!upstreamBabelTransformer) throw new Error("Upstream Metro config has no Babel transformer");
  const pointer = path.join(path.dirname(generated), "upstreamBabelTransformer.cjs");
  const pointerSource = `module.exports = require(${JSON.stringify(upstreamBabelTransformer)});\n`;
  if (!fs.existsSync(pointer) || fs.readFileSync(pointer, "utf8") !== pointerSource)
    fs.writeFileSync(pointer, pointerSource);
  return {
    ...config,
    transformer: {
      ...config.transformer,
      babelTransformerPath: require.resolve("./src/atum/brandTransformer.cjs"),
    },
    resolver: {
      ...config.resolver,
      extraNodeModules: {
        ...config.resolver?.extraNodeModules,
        "@t3tools/mobile-third-party-licenses": licensesRoot,
      },
      resolveRequest: createAtumResolveRequest({
        projectRoot: __dirname,
        upstreamResolveRequest: config.resolver?.resolveRequest ?? null,
      }),
    },
  };
}

module.exports = Promise.resolve(require(upstreamConfigPath)).then(withAtumGraft);
