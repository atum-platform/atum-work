# T3 Mobile graft for Atum Work (iOS)

This is the packaging layer that embeds the unmodified T3 Mobile app (`apps/mobile`) inside the Atum iOS app. Atum loads it as an expo-brownfield SwiftPM package. Requirement: `REQ-T3-MOBILE-LITERAL-GRAFT-01`. This document covers Phase 0, workstream P1-C and workstream P1-D1 (host chrome, peer session and Atum routes). The plan is `plan-t3-mobile-literal-graft-20261221.md` (§2, §3.1, §3.4–3.6, §4.4) in the coordinator's session memory.

Upstream sources stay byte-identical apart from the exact `"expo-brownfield": "58.0.20"` pin in `apps/mobile/package.json` (plus its lockfile entries) and the one-line tier-3 seams listed under [Upstream seams](#upstream-seams). Everything else is overlay code: it is staged only during a build, or swapped in through Metro aliases.

## Files

| File                                                                       | Role                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/mobile/app.config.atum.ts`                                           | Pure filters over upstream's Expo config and `package.json`. Removes the standalone-only plugins and turns off OTA updates (`runtimeVersion`, `updates.url`, EAS, Clerk and relay extras are all dropped). Adds the `expo-brownfield` plugin (`AtumWorkMobile`, `com.atum.mobile.WorkMobile`). Appends the iOS autolinking exclusions and points `main` at `index.atum.ts`. The build fails if `expo-build-properties` (iOS 18.0), `withIosCocoaPodsUuidCache` or `expo-sensors` (`motionPermission: false`) go missing.                                                                                                                                                                                                                                                    |
| `apps/mobile/metro.config.atum.js`                                         | Upstream's Metro config with the alias resolver installed ahead of Uniwind's. It also writes `.generated/atum/third-party-licenses/` (upstream's manifest with payment-host `sourceUrl`s suppressed to `null`, failing the build if a payment host appears anywhere else) and points `@t3tools/mobile-third-party-licenses` at it.                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `apps/mobile/src/atum/graftAliases.cjs`                                    | The alias table. Covers stripped packages, wrapped packages (`react-native-webview` → incognito wrapper, `expo-secure-store` → scoped wrapper), tier-1 module stubs, tier-2 route stubs and the non-English catalogs (→ `{}`). Each wrapper can reach its own native package. The sharing wrapper disables the inbox and keeps outbound sharing.                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `apps/mobile/index.atum.ts`                                                | The graft entry. Calls `setAtumGraftMode(true)` and binds the host bridge and the link opener. Runs the launch owner-token fence _before_ `src/startup.ts` loads. Registers `main`. With `initialProps.g0SmokeMode === true` it mounts the G0 native smoke screen (`src/atum/g0Smoke.tsx`) and reports `g0.smoke` instead.                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `apps/mobile/src/atum/openExternalUrl.ts`                                  | Same exports as upstream `lib/openExternalUrl`. Every link goes to the host as `link.open { generation, url, target }`, and Atum's LinkPolicy decides what happens. It never imports `Linking`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `apps/mobile/src/atum/webViewLinkGuard.ts`                                 | react-native-webview opens URLs outside `originWhitelist` with `Linking` by itself. The graft WebView therefore passes `["*"]`, and this guard restricts navigation to the source web origin and exact `about:blank`. External top-frame links and popups go to `link.open`. Active payloads, local files and cross-origin subframes are blocked.                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `apps/mobile/src/atum/scopedSecureStore.ts` + `stubs/scopedSecureStore.ts` | Every Keychain call uses service `com.atum.mobile.work-graft`. Any access group is dropped.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `apps/mobile/src/atum/storageManifest.ts`                                  | Every T3-owned storage location, in the key order of Swift `WorkGraftStorageManifest.Inventory` (atum-mobile `WorkGraftLifecycle.swift`). It has a validator that mirrors the Swift guards and a deterministic serializer.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `apps/mobile/src/atum/stubs/*`                                             | Inert stand-ins. Clerk is signed out. Updates, notifications, camera, observe, quick actions and widgets do nothing. Local previews and media show "Open on your Mac". Voice and read-aloud are off. Audio-session tokens never own the session. Excluded routes pop themselves.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `apps/mobile/src/atum/chrome.ts` + `chromeFrame.ts` + `chromeContext.ts`   | Host chrome (P1-D1, P3). Reports `chrome.state` and `chrome.rootState`, applies `chrome.update`, `chrome.search` and `chrome.action`. The frame pads T3's root screen above the host tab bar and gives the UI wrappers the chrome through context. See [Host chrome and peer wire](#host-chrome-and-peer-wire-p1-d1).                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `apps/mobile/src/atum/graftSession.ts` + `liveOnboarding.ts`               | Starts the P1-B peer engine on T3's own connection services after the fence passes: snapshots, credential issuance, renewal recovery from T3's supervisor failures (`connectionFailureFeed.ts`), Mac display names. Stops on `account.teardown`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `apps/mobile/src/atum/routes/*`                                            | Tier-2 route screens. `AtumMacsRoute.tsx` replaces every "Add environment" route with the account's Macs in calm, locked states (`macsPresentation.ts`, `copy.ts`). `ExcludedRoute.tsx` pops excluded settings, voice, usage and Connect routes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `apps/mobile/src/atum/seams.ts`                                            | Tier-3 seams, identity outside graft mode (see [Upstream seams](#upstream-seams)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `apps/mobile/src/atum/copy.ts`                                             | The locked English copy (owner ruling: Phase 1 ships English-only with the stock T3 look). No other Atum string is shown.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `apps/mobile/src/atum/ui/*`                                                | UI assimilation (`REQ-T3-MOBILE-UI-ASSIMILATION-01`). `atumPalette.ts` feeds Desktop Work's palette (`atum-work/theme/atum.json`) through upstream's own `createMobileThemeVariables`, on Atum Mobile's phone surfaces. `mobileThemeVariables.ts` (tier 1) answers every theme id with it. `AtumEclipseMark.tsx` draws the canonical eclipse; `CompactBrandTitle.tsx`, `BrandMark.tsx`, `T3Wordmark.tsx` and `brandAssets.ts` (tier 1) replace T3's logo, wordmark, "Code" suffix and stage badges with the eclipse and "Atum Work", and leave the Work root header without a logo or title. The native chrome wrappers and the Phosphor icons live here too. See [UI assimilation](#ui-assimilation) and [Native root chrome and icons](#native-root-chrome-and-icons-p3). |
| `apps/mobile/src/atum/brandSource.cjs` + `brandTransformer.cjs`            | Bundle-time product copy rebrand. `metro.config.atum.js` installs `brandTransformer.cjs` as the Babel transformer; it applies Desktop Work's `atum-work/brand.rules.json` tokens and package entries, plus pinned mobile entries, before upstream's transformer.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `apps/mobile/src/atum/paymentHosts.cjs`                                    | One payment-host list (host App Review scanner `PAYMENT_HOSTS` plus `LinkPolicy.purchaseHosts`) for license manifest `sourceUrl` sanitization and the byte scan.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `apps/mobile/src/atum/withAtumBrownfieldPodfile.cjs`                       | Repairs expo-brownfield's Podfile splice in either plugin order; tested against the real `addPrebuiltSettings` and the real UUID-cache plugin.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `scripts/atum-work/mobile/verify-module-graph.mjs`                         | The absence proof over a Metro source map (see below).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `scripts/atum-work/mobile/build-apple.mjs`                                 | The producer build. Runs on the build host only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

## Building (build host only)

```sh
node scripts/atum-work/mobile/build-apple.mjs --out /Volumes/<disk>/atum-work-mobile/<tag> --dry-run   # print the plan
node scripts/atum-work/mobile/build-apple.mjs --out /Volumes/<disk>/atum-work-mobile/<tag>
node scripts/atum-work/mobile/build-apple.mjs --restore   # only after a crashed run
```

Low-disk options for the 8 GiB mini (both opt-in; the default plan is unchanged and `--dry-run` output is deterministic):

- `--simulator-arm64-only` sets `XCODE_XCCONFIG_FILE` to `<out>/atum-arm64-simulator.xcconfig` (`EXCLUDED_ARCHS[sdk=iphonesimulator*] = x86_64`) for the `expo-brownfield build:ios` step only. The x86_64 simulator slice doubled compile disk use and caused ENOSPC. The receipt records `simulatorArchs: ["arm64"]` (otherwise `"standard"`). Apple Silicon simulators need only arm64.
- `--install-filter` runs `pnpm install --frozen-lockfile --filter @t3tools/mobile...` (same lockfile).
- `--jobs` is not offered: expo-brownfield 58.0.20 runs one fixed `xcodebuild` (both generic destinations, no `-jobs` or `ARCHS` passthrough), and xcodebuild reads no job count from the environment. Limiting jobs needs a host-wide Xcode default (`IDEBuildOperationMaxNumberOfConcurrentCompileTasks`), which is an operator choice on the mini, not a script flag.

The script refuses to run unless the hostname matches `mac-mini` (override with `ATUM_BUILD_HOST=1`), the tree is clean, and the pin is present in both `package.json` and `pnpm-lock.yaml`. `--out` must point to a fresh empty directory outside the repository. The steps:

1. `pnpm install --frozen-lockfile`.
2. Stage, with a journal file (`apps/mobile/.atum-graft-staging.json`):
   - `app.config.ts` → `app.config.upstream.ts`, with a shim that exports `toAtumGraftConfig(upstream)`;
   - `metro.config.js` → `metro.config.upstream.js`, with a shim that requires `metro.config.atum.js`;
   - `package.json` → backed up, then the staged copy is written.
3. Preflight bundle with `expo export:embed`, then the graph proof. The build stops on any hit.
4. `expo prebuild --clean --platform ios`.
5. `expo-brownfield build:ios --release --scheme AtumWorkMobile --package AtumWorkMobile --artifacts <out>/artifacts-release`. There is no `--configuration` flag; `--release` selects Release. `SOURCEMAP_FILE` makes Xcode's bundle phase write the source map of the bundle it actually embeds.
6. The graph proof checks separate device and simulator maps. Both actual framework bundles must pass the byte scan. Every artifact is checked for purchase hosts. Then the staging is always restored, including on error and on SIGINT/SIGTERM.
7. Validate `storageManifest.json` and include it beside each embedded bundle before checksumming.
8. Write `receipt.json` and `receipt.json.sha256` after validating the SwiftPM targets under `AtumWorkMobile` or `AtumWorkMobile-release`. The receipt includes
   - commit, upstream tag, `apps/mobile` tree SHA, protocol version;
   - expo, react-native, hermes and expo-brownfield versions;
   - lockfile, overlay config and alias table SHA-256s;
   - the excluded modules, the storage manifest SHA-256 and its schema gaps, and both graph summaries;
   - Xcode and SDK versions;
   - per xcframework: zip SHA-256, SwiftPM checksum, and `minos` and size for each slice;
   - `main.jsbundle` SHA-256 and the SHA-256 of the bundled (sanitized) licence module;
   - `simulatorArchs`.

Expo's `export:embed` ignores `--config`. To bundle by hand on a development machine, use the override: `EXPO_OVERRIDE_METRO_CONFIG=$PWD/metro.config.atum.js pnpm exec expo export:embed --platform ios --dev false --entry-file index.atum.ts --bundle-output … --sourcemap-output …`. That is JS only, and it is safe on the Air.

### Verify the iPhone package

Same-repository pull requests into `release/mobile-work-ios` build the exact head on GitHub's standard public `macos-26-intel` (`x86_64`) runner, cross-compiling `arm64` device and `arm64` simulator slices for unsigned verification on the [standard GitHub image](https://github.com/actions/runner-images/blob/main/images/macos/macos-26-Readme.md). Xcode 26.6 includes the iOS 26.5 SDK. The filtered Expo build excludes the separate `apps/mobile-nitro` Swift 6.4 packages. Verify code gated on the iOS 27.1 SDK separately with the release toolchain.

The job pins `DEVELOPER_DIR` to `/Applications/Xcode_26.6.app/Contents/Developer` and fails if Xcode 26.6 is absent. The workflow compares repository IDs because Atum Work is itself a fork. It copies the credential-free sparse checkout to a neutral path and removes its remote, keeping the terminal libraries without fetching the excluded reference trees. The arm64 simulator configuration includes the supplied compiler path maps. Both device and simulator builds must pass. Nothing is signed for distribution, cached for reuse or uploaded.

Run `node --test .github/scripts/atum-work-apple-output.test.mjs` for the small fixtures. After the arm64 build, use the original clean checkout and its generated notices to verify the result.

```sh
node scripts/atum-work/mobile/verify-apple-output.mjs --out "$OUT" \
  --expected-commit "$(git rev-parse HEAD)" --simulator-arm64-only \
  --forbid-path "$HOME" --remapped-root "$(pwd -P)"
```

The verifier checks the two actual bundle digests and storage manifests against the receipt, decodes both licence lists, checks the Apple slices and tries importing the package for both SDKs. A module path alone cannot confirm which text shipped. The verifier also requires the full text of every graft notice in each packaged `main.jsbundle`, accepting Hermes strings or escaped JSON. Keep the dependency lock, module maps, symbols and notices with the build for release review. A green verification run alone does not publish the package or approve its privacy and attribution disclosures.

## Module-graph proof

`verify-module-graph.mjs --sourcemap <map> --bundle <bundle>` reads Metro's module list. Expo writes sources relative to the server root, with a leading `/`. The proof fails on any of these:

- any module of a stripped package (including every `@clerk/*` package);
- the real file behind any tier-1 or tier-2 alias (except the `ATUM_WRAPPED_SOURCES` modules, which stay in the bundle behind their wrappers), any real `features/voice-input/*` file, `modules/t3-preview-tunnel` / `t3-voice-transcription`, and upstream `.generated/third-party-licenses/*` (in place of or alongside the graft manifest);
- any non-English catalog;
- these call sites:
  - `Linking.openURL(` in any module, dependencies included;
  - `setAudioModeAsync(` and `setIsAudioActiveAsync(` in first-party code;
- a missing `index.atum.ts`, `src/atum/openExternalUrl.ts`, or `.generated/atum/third-party-licenses/index.js` (in both preflight and embedded graphs);
- any alias target, or aliased upstream module, that is missing on disk;
- any payment host from `paymentHosts.cjs` (bare `stripe.com`, `stripe.network`, `vnpayment.vn` and the rest, subdomains included) in any module, and in the bundle and artifact bytes (UTF-8 and UTF-16).

Reviewed exceptions:

- Metro extracts only the navigation helpers from `lib/appLinking`. The complete module fails the graph check.
- `react-native-webview/src/WebViewShared.tsx`'s `Linking` fallback is allowed. It cannot be reached because of the WebView guard, and `webViewLinkGuard.test.ts` pins that guard.

`--targets-only` checks only that alias targets are present.

The byte scan caught four case-insensitive `gift` matches after localization stripping. The graft omits two GitHub emoji shortcodes and the disabled read-aloud catalog. It uses the upstream decoder's lite entry because the legacy multi-byte table contains the fourth match. Legacy encodings such as GB18030 now depend on native support. The host review scanner and Mach-O checks remain mandatory.

The one `stripe.com` hit was the `@stripe/stripe-js` `sourceUrl` in upstream's generated licence manifest (Clerk's transitive dependency; Clerk itself is stripped). The graft suppresses payment-host `sourceUrl` values to `null` (matching the shared manifest contract's optional `sourceUrl`), keeps names, licences, notice texts and unrelated links byte-for-byte unchanged, and fails the build if a payment host appears anywhere else (including in `noticeText`). It also appends seven additive mobile-only custom notices from `third-party-licenses.mobile-graft.config.json` (T3 Code, Phosphor Icons 2.1.1, remend 1.3.1, `@pierre/trees` 1.0.0 LICENSE+NOTICE, `@pierre/vscode-icons` 0.0.10, verbatim Lucide Icons 0.564.0 `LUCIDE-LICENSE` incl. Feather, and selfh.st/icons Azure DevOps CC BY 4.0 attribution) through `generateThirdPartyLicenseManifest` with `packageManifests: []` (no second dependency walk, no upstream edits, and no claim of third-party trademark clearance).

`expo-sensors` stays linked. Its one caller is kept: `features/devices/DevicePreviewRouteScreen.tsx:15` imports `Accelerometer` for shake detection in device preview (`ThreadDevicePreview` in `Stack.tsx` and `features/threads/thread-inspector-preview.tsx`). The JS bundle contains no `CMPedometer` string; `motionPermission: false` stays enforced. Whether the linked ExpoSensors binary's pedometer symbols trip App Review is for the host's Mach-O scan.

## Host chrome and peer wire (P1-D1)

Every message is generation-stamped, closed and secret-free. AtumMobile's host bridge (P1-D2) routes them; the peer payloads match `WorkPeerBridge.swift` exactly (`wireParity.test.ts`: optionals are required keys with explicit `null`, `revision` is a String).

| Direction             | Op                                          | Payload                                                                                                                                                                              |
| --------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| JS → host             | `peers.get` (request)                       | reply `atum.work.peers/1` snapshot                                                                                                                                                   |
| host → JS             | `peers.snapshot`                            | `{ generation, payload: snapshot }`, `seq` monotonic                                                                                                                                 |
| JS → host             | `peers.issueCredential` (request)           | `{ deviceServiceId, environmentId, reason }`; reply `Issued` or `{ ok: false, code }`                                                                                                |
| JS → host             | `peers.refresh`                             | `{ reason }`                                                                                                                                                                         |
| JS → host             | `peers.requireReconnect`                    | `{ deviceServiceId, environmentId }`; native `requireReconnect(generation, deviceServiceId, environmentId)`                                                                          |
| JS → host             | `transport.failed`                          | `{ environmentId, code }`                                                                                                                                                            |
| JS → host             | `link.open`                                 | `{ url, target }`                                                                                                                                                                    |
| JS → host             | `chrome.state`                              | `{ depth, keyboardVisible }`, sent on mount and on every change                                                                                                                      |
| host → JS             | `peers.probe`                               | `{id, deviceServiceId, environmentId}` during automatic renewal. JS returns `{replyTo, generation, payload}` with a typed result and event, or `ambiguous`.                          |
| host → JS             | `host.chrome` / `chrome.update`             | `{ bottomTabBarInset, topHeaderInset }` (points, each clamped to 0–200, rounded to half points and applied on its own); `initialProps` seeds both, plus the fixed `nativeRootHeader` |
| host → JS             | `chrome.search`                             | `{ query, active }`: the text of the host's search field, and whether it is being edited                                                                                             |
| host → JS             | `chrome.action`                             | `{ action }`, one of `newTask`, `newProject`, `openEnvironments`, `openSettings`; anything else is ignored                                                                           |
| JS → host             | `chrome.rootState`                          | `{ canNewTask, canNewProject, activeTab, connectionBanner }`, sent once the workspace mounts and on every change                                                                     |
| JS → host             | `account.cleanupRequired`                   | `{ reason }`                                                                                                                                                                         |
| host → JS / JS → host | `account.teardown` / `account.teardown.ack` | stops the peer session, chrome and link dispatch                                                                                                                                     |
| JS → host             | `g0.smoke`                                  | G0 only                                                                                                                                                                              |

`peers.refresh` reasons map to Swift `RefreshReason` as `route_expired` → `staleRoute`, `transport_failed` → `transportFailed`, `foreground` → `foreground`, `user_retry` → `discovery`.

Closed vocabularies (both sides): issue reasons `first_pair`, `expired`, `renewal_rejected`, `credential_unusable`, `user_reconnect`; failure codes `offline`, `unreachable`, `restricted`, `denied`, `unavailable`, `needs_update`, `rate_limited`, `budget_exhausted`, `stale_generation`.

Chrome: `depth` is the focused chain of stack indexes from `rootNavigationRef` (no `App.tsx` edit; the ref queues listeners until it is attached). The host hides its tab bar when `depth > 0` or the keyboard is up. At depth 0 the frame pads by `bottomTabBarInset`, so T3's root list and composer sit above the bar; pushed screens get the normal safe area. The native root header has its own section: [Native root chrome and icons](#native-root-chrome-and-icons-p3). Appearance needs no message: T3's theme mode is pinned to `system` (`stubs/mobileTheme.ts`, tier 1) and follows the host's trait collection.

Startup: `index.atum.ts` creates the chrome with the bridge, then after the owner fence passes and `src/startup.ts` loads, starts `graftSession.ts` and the chrome observers and renders `App` inside the chrome frame. `g0SmokeMode` is unchanged and starts neither.

## Upstream seams

The primary hooks in `src/atum/seams.ts` return their inputs unchanged outside graft mode. `seams.test.ts` pins those call sites.

| File                                                                | Seam                                  | Graft behaviour                                                                                                                                                         |
| ------------------------------------------------------------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `features/layout/workspace/useSystemWorkspaceTabBar.ts` (2 returns) | `atumSeams.workspaceTabDock`          | T3's floating workspace dock and system tab bar are off; Atum owns the one bottom bar and T3 moves compose to its header, which the host's native root header replaces. |
| `features/settings/SettingsRouteScreen.tsx`                         | `atumSeams.settingsSections`          | Drops Appearance, Navigation, Language, Voice, Notifications, Auth and Usage rows.                                                                                      |
| `state/presentation.ts`                                             | `atumSeams.presentedCatalogValueAtom` | Every environment label shows the Mac's Atum display name, never a UUID, server label or tunnel host.                                                                   |

The sidebar, Home, identity summaries and PR routing share the presented catalog. In graft mode `state/environments.ts`, PR routing and `ConnectionEnvironmentRow.tsx` hide addresses. The row still validates the actual saved address before enabling or reconnecting. Metro strips `EnvironmentRoutesSection` and the iPad/medium-width `WorkspaceTabDock`. The P1-B handoff guards are unchanged. `SettingsLanguageRouteScreen` is not aliased because `SettingsProjectGroupingRouteScreen` imports its `LanguageSettingsSection`; its settings row is hidden by the seam instead.

## UI assimilation

`REQ-T3-MOBILE-UI-ASSIMILATION-01` (owner, TestFlight v1.0.37: "Work on mobile literally still has t3 code logo"). Work in Atum Mobile now uses Atum's brand and palette. Nothing upstream changed: everything goes through tier-1 aliases and the Atum Metro transformer.

- **Brand marks.** The Work root header has no logo and no title (owner, 23 Dec 2026): `CompactBrandTitle` renders nothing, and the host shows the connection status from `chrome.rootState`. There is no T3 wordmark, "Code" suffix or Dev/Nightly badge. Loading, welcome and about surfaces show the badge and "Atum Work" with no tagline. The thread work log's "t3-code" source icon is the tinted eclipse glyph. T3's app-icon PNGs drop out of the bundle.
- **Icons.** Every in-app icon comes from Atum Mobile's Phosphor catalog; see [Native root chrome and icons](#native-root-chrome-and-icons-p3).
- **Copy.** `brandSource.cjs` uses the app’s Babel parser to select message text, static product slots, JSX and reviewed display literals. It edits their raw source ranges before GT computes message hashes. This assumes the English-only graft. Any future translated catalogs must use the branded source hashes. It applies the following rules.
  - Desktop's tokens (`T3 Code` → `Atum`, `T3 Connect` → `Connect`, …, then `T3 ` → `Atum `) to `apps/mobile/src`, `packages/shared` and `packages/client-runtime`.
  - Desktop's exact entries for those packages and `packages/contracts`.
  - Count-pinned mobile entries for bare "T3" sample data and contract messages a phone user can see.

  Contracts take exact messages only. Protocol and lookup keys, URLs, Android folder names, agent instructions, the project file schema, relay and pairing metadata, partner wording and the prebuilt preview script keep their original values. The source tests pin these exceptions.

- **Host appearance.** The graft resolver routes the appearance provider through `ui/mobileThemeRuntime.ts`. It keeps upstream font updates and filters out appearance writes. Even resetting to `unspecified` would change every iOS window. The provider still observes the system with `useColorScheme`.

- **Palette.** The source is Desktop Work's palette, role for role. Only surfaces come from Atum Mobile (`phone-design.json`, Kit `sunk`), so Chats, Work and Drive share one ground:

  | Role                           | Light                 | Dark                  |
  | ------------------------------ | --------------------- | --------------------- |
  | screen / drawer / header       | `#f4f5f7`             | `#17181c`             |
  | card / grouped card            | `#ffffff`             | `#232429`             |
  | subtle (inset fill)            | `#ebedf0`             | `#2a2b31`             |
  | user bubble                    | `#e6e8eb`             | `#2c2e33`             |
  | foreground                     | `#1b1d22`             | `#ecedf0`             |
  | foreground muted / placeholder | `#5f646d`             | `#9da2ab`             |
  | primary / primary foreground   | `#1b1d22` / `#ffffff` | `#ecedf0` / `#17181c` |
  | danger / warning text          | `#b42318` / `#9a5800` | `#f0716a` / `#f0a93b` |

  `stubs/mobileTheme.ts` locks the theme: every saved theme id (Ocean, Material You, …) resolves to the default id, and terminal, HTML-render and preview lookups answer with Atum's colours. The mode stays `system`. Navigation and native composer themes derive from the same variables. `atumPalette.test.ts` checks WCAG AA (4.5:1 for every text role on every surface and every paired foreground) in both appearances, and parity with `atum.json` and the Atum Mobile exports when present (`ATUM_MOBILE_DESIGN_DIR`).

## Native root chrome and icons (P3)

`REQ-WORK-NATIVE-CHROME-NORMALIZATION-01`. The owner asked for the same header and icons as the rest of the app, "using same code/ same icons etc.", not a look-alike. So the host draws its own SwiftUI `PhoneRootHeader` over Work's root, and T3 draws none.

With `initialProps.nativeRootHeader === true`:

- **Header.** T3's root bar, title, search field and toolbar buttons are not drawn. The Threads, PRs and other workspace lists share that card. On iPhone they stay hidden while a pushed screen covers the root, so nothing flashes during a back swipe. In a split view the list stays visible after a push, so T3's own header returns there while `depth > 0`.
- **Inset.** `topHeaderInset` is added to the top safe area that T3's root lists already read. Lists start below the host's header and scroll beneath it. The host sends `0` while a pushed screen hides its header. JS ignores that zero and keeps the last height, because the covered list would otherwise come back resting underneath the header. The first height may arrive after mount: a list at rest moves down with it.
- **Search.** `chrome.search` goes to the selected tab through T3's own `search`, `query`, `expand` and `cancelSearch` steps. `{ query: "", active: false }` is Cancel. The last search is kept for a workspace that mounts later. T3 clears a search when it opens a result; back at the root the list follows the host's field again.
- **Actions.** `newTask` runs T3's `startNewTask()`. `newProject` opens Add project. `openEnvironments` opens the Macs screen, one Back from the root. `openSettings` opens T3's Settings list. An action that arrives with no workspace mounted is dropped.
- **Root state.** `canNewTask` is true once the account has a Mac, because T3 queues tasks offline. `canNewProject` needs a connected Mac. `activeTab` is T3's selected tab, or `settings`. `connectionBanner` is T3's status text, shown after the same 800 ms delay its header title used.

Pushed screens keep T3's native header and Back button. The graft adds Back to the Settings list because T3 normally leaves it through its tab dock. In a split view, Back on the list closes both Settings and its detail so the host sees depth zero again. The button works with or without `nativeRootHeader`.

Without `nativeRootHeader` T3 draws its own root header as before, with no logo or title.

**Wrapped sources.** `ATUM_WRAPPED_SOURCES` in `graftAliases.cjs` holds four upstream modules that stay in the bundle behind an Atum wrapper: `native/V5StackHeader`, `native/NativeColumnContent`, `features/layout/workspace/WorkspaceNativeTabs` and `features/layout/workspace/workspace-list-insets`. Every importer gets the wrapper, and only the wrapper reaches the real module.

**Icons.** `ui/atumPhosphorIcons.ts` is generated from Atum Mobile's `ios/Vendor/AtumKitIcons/phosphor-icons.json` and `phosphor-map.json`: the exact 256×256 Light paths, plus Fill for the few filled states. `ui/AppSymbol.tsx` maps every name T3 uses to one of them and draws it with `react-native-svg`. The two Tabler glyphs iOS screens import directly are aliased as well. The map's excluded icon is not in the table.

- `src/atum/ui/atumPhosphorIcons.test.tsx` compares every path with the catalog when an Atum Mobile checkout is present. `ATUM_MOBILE_DESIGN_DIR` points it at another checkout's `ios/Vendor/AtumDesign`; without one that check is skipped.
- A T3 update that adds an icon name fails that test until the name is mapped.
- Names with no exact counterpart use the closest icon. Closed and draft pull requests share `git-pull-request`, for example.
- UIKit draws native bar buttons and context menus on pushed screens. They take SF Symbol names only, so they keep SF Symbols.

## Runtime ownership

The first host mount calls `initialize()`. After detaching and calling `cleanupPreviousInstance()`, the next mount calls `initializeInstance()`. JS rejects owner or generation changes in a surviving runtime, retires link dispatch on teardown and skips account startup in smoke mode. On retirement the graft invokes the existing foundation disposers for app services, startup subscriptions, registry and storage. The bridge rejects outstanding calls before acknowledging teardown, including a teardown stamped with the outgoing generation. G0.14 must still prove disposal on device. The producer supports the isolated spike only until the host covers all wipe locations.

## Storage manifest

`storageManifest.test.ts` scans `src/**` (excluding tests) for `SecureStore.`, `Paths.document`, `Paths.cache`, `openDatabaseAsync`, `new Directory(` and `new File(`. It requires an exact count per file in `ATUM_STORAGE_SITE_COVERAGE`. Every location a file claims to cover must be in the manifest. A new call site fails the test until the manifest is updated.

`ATUM_STORAGE_SCHEMA_GAPS` lists real locations that the P1-G Swift schema cannot yet express. They ship in the receipt and must be fixed in the Swift schema before G1.2a:

- `Library/Caches/t3-upload-*`. Uploads stage in Caches, but Swift accepts only `["tmp/t3-upload-*"]`.
- The native `tmp/t3-save-*` and `tmp/t3-preview-*` prefixes. Swift accepts a single temporary prefix.
- Tunnel cookie origins. These are per-Mac runtime data, so the host must union the origins it recorded.

## Deferred

- With T3's dock off, iPhone users lose T3's PRs and Issues tabs. The host's native `+` menu reaches Settings and Environments through `chrome.action`.
- Vietnamese copy follows the English Phase 1. The Atum palette and brand landed with `REQ-T3-MOBILE-UI-ASSIMILATION-01` ([UI assimilation](#ui-assimilation)).
- Rebranding the prebuilt preview-stream WebView script (`.generated/preview-stream`). It carries contract schema text and renders no UI.
- P1-D2 must implement the host side of `chrome.state`, `chrome.update` and `peers.requireReconnect` in `AtumWorkHostBridge.swift`.

- The plan's "apply the mobile brand map" staging step is now the Metro transformer (`brandTransformer.cjs`). `build-apple.mjs` gets it through `metro.config.atum.js` with no separate staging.
- Publishing the binary-package repo (§2.2 step 6) and the AtumMobile consumer pin.
- The first real build on nms-mac-mini. The exact artifact list, the sizes and the G0 smoke results on device are recorded in Phase 0.
- The fork-surface baseline in `scripts/atum-work/fork-surface.json` still needs updating at assembly. The P1-B parent already measures +4 modified upstream files over the baseline, and this change adds `apps/mobile/package.json` (the plan's one sanctioned edit).
