// expo-brownfield@58.0.20 addPrebuiltSettings splices before the first `end` in post_install,
// inside withIosCocoaPodsUuidCache's `filter_map do ... end.max`. Order-independent: before it,
// pre-insert the block so it skips; after it, lift the misplaced splice to the top.
const { withPodfile } = require("expo/config-plugins");

const MARKER = "-no-verify-emitted-module-interface";
const ANCHOR = "post_install do |installer|\n";
const PREBUILT_BLOCK = [
  "    installer.pods_project.targets.each do |t|",
  "      t.build_configurations.each do |config|",
  "        config.build_settings['SWIFT_VERIFY_EMITTED_MODULE_INTERFACE'] = 'NO'",
  "        flags = config.build_settings['OTHER_SWIFT_FLAGS'] || '$(inherited)'",
  "        config.build_settings['OTHER_SWIFT_FLAGS'] = \"#{flags} -no-verify-emitted-module-interface\"",
  "      end",
  "    end",
].join("\n");

/** Pure Podfile transform; idempotent. */
function applyAtumBrownfieldPodfile(contents) {
  if (!contents.includes(ANCHOR)) {
    throw new Error("withAtumBrownfieldPodfile: post_install block not found in Podfile");
  }
  if (!contents.includes(MARKER)) return contents.replace(ANCHOR, `${ANCHOR}${PREBUILT_BLOCK}\n`);
  const misplaced = `\n\n${PREBUILT_BLOCK}\n    end.max || -1`;
  if (!contents.includes(misplaced)) return contents;
  return contents
    .replace(misplaced, "\n    end.max || -1")
    .replace(ANCHOR, `${ANCHOR}${PREBUILT_BLOCK}\n`);
}

module.exports = function withAtumBrownfieldPodfile(config) {
  return withPodfile(config, (nextConfig) => {
    nextConfig.modResults.contents = applyAtumBrownfieldPodfile(nextConfig.modResults.contents);
    return nextConfig;
  });
};
module.exports.applyAtumBrownfieldPodfile = applyAtumBrownfieldPodfile;
module.exports.PREBUILT_BLOCK = PREBUILT_BLOCK;
