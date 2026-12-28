import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { fromJsonStringPretty, fromLenientJson } from "@t3tools/shared/schemaJson";
import {
  applyAtumWorkSettingsPatch,
  AtumWorkSettings,
  AtumWorkSettingsError,
  DEFAULT_ATUM_WORK_SETTINGS,
  extractLegacyWorkSettingsFromRawServerSettings,
  type AtumWorkSettingsPatch,
} from "@t3tools/shared/workSettings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";

const decodeWorkSettings = Schema.decodeUnknownEffect(fromLenientJson(AtumWorkSettings));
const encodeWorkSettingsJson = Schema.encodeUnknownEffect(fromJsonStringPretty(AtumWorkSettings));

export class AtumWorkSettingsService extends Context.Service<
  AtumWorkSettingsService,
  {
    readonly start: Effect.Effect<void, AtumWorkSettingsError>;
    readonly getSettings: Effect.Effect<AtumWorkSettings, AtumWorkSettingsError>;
    readonly updateSettings: (
      patch: AtumWorkSettingsPatch,
    ) => Effect.Effect<AtumWorkSettings, AtumWorkSettingsError>;
    readonly streamChanges: Stream.Stream<AtumWorkSettings>;
  }
>()("t3/atum/AtumWorkSettingsService") {}

export const ATUM_WORK_SETTINGS_FILENAME = "atum-work-settings.json";

export const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const settingsPath = path.join(path.dirname(config.settingsPath), ATUM_WORK_SETTINGS_FILENAME);
  const stateRef = yield* Ref.make<AtumWorkSettings>(DEFAULT_ATUM_WORK_SETTINGS);
  const loadedRef = yield* Ref.make(false);
  const semaphore = Semaphore.makeUnsafe(1);
  const pubsub = yield* PubSub.sliding<AtumWorkSettings>(64);

  const persist = (next: AtumWorkSettings): Effect.Effect<void, AtumWorkSettingsError> =>
    Effect.gen(function* () {
      const encoded = yield* encodeWorkSettingsJson(next).pipe(
        Effect.mapError(
          (cause) =>
            new AtumWorkSettingsError({
              settingsPath,
              operation: "encode",
              message: "Failed to encode Atum Work settings.",
              cause,
            }),
        ),
      );
      yield* writeFileStringAtomically({ filePath: settingsPath, contents: `${encoded}\n` }).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.mapError(
          (cause) =>
            new AtumWorkSettingsError({
              settingsPath,
              operation: "write",
              message: "Failed to persist Atum Work settings.",
              cause,
            }),
        ),
      );
    });

  const loadLocked = Effect.gen(function* () {
    if (yield* Ref.get(loadedRef)) {
      return;
    }
    const exists = yield* fs.exists(settingsPath).pipe(Effect.orElseSucceed(() => false));
    if (exists) {
      const raw = yield* fs.readFileString(settingsPath).pipe(
        Effect.mapError(
          (cause) =>
            new AtumWorkSettingsError({
              settingsPath,
              operation: "read",
              message: "Failed to read Atum Work settings.",
              cause,
            }),
        ),
      );
      const decoded = yield* decodeWorkSettings(raw).pipe(
        Effect.orElseSucceed(() => DEFAULT_ATUM_WORK_SETTINGS),
      );
      yield* Ref.set(stateRef, decoded);
      yield* Ref.set(loadedRef, true);
      return;
    }

    // First-boot transparent import from legacy pre-Wave-8 `settings.json` keys so upgrading
    // users keep `agentInstructions`, `atumSurfaceMode`, `providerFallbackOrder`, and overrides.
    const legacyExists = yield* fs
      .exists(config.settingsPath)
      .pipe(Effect.orElseSucceed(() => false));
    if (legacyExists) {
      const legacyRaw = yield* fs
        .readFileString(config.settingsPath)
        .pipe(Effect.orElseSucceed(() => null));
      if (legacyRaw !== null) {
        const parsed = yield* Effect.try(() => JSON.parse(legacyRaw) as unknown).pipe(
          Effect.orElseSucceed(() => null),
        );
        const migratedPatch = extractLegacyWorkSettingsFromRawServerSettings(parsed);
        if (migratedPatch !== null) {
          const imported = applyAtumWorkSettingsPatch(DEFAULT_ATUM_WORK_SETTINGS, migratedPatch);
          yield* persist(imported).pipe(Effect.ignore);
          yield* Ref.set(stateRef, imported);
          yield* Ref.set(loadedRef, true);
          return;
        }
      }
    }

    yield* Ref.set(stateRef, DEFAULT_ATUM_WORK_SETTINGS);
    yield* Ref.set(loadedRef, true);
  });

  const ensureLoaded = Effect.gen(function* () {
    if (yield* Ref.get(loadedRef)) return;
    yield* semaphore.withPermits(1)(loadLocked);
  });

  const start = ensureLoaded;

  const getSettings = ensureLoaded.pipe(Effect.andThen(Ref.get(stateRef)));

  const updateSettings = (
    patch: AtumWorkSettingsPatch,
  ): Effect.Effect<AtumWorkSettings, AtumWorkSettingsError> =>
    semaphore.withPermits(1)(
      Effect.gen(function* () {
        yield* loadLocked;
        const current = yield* Ref.get(stateRef);
        const next = applyAtumWorkSettingsPatch(current, patch);
        yield* persist(next);
        yield* Ref.set(stateRef, next);
        yield* PubSub.publish(pubsub, next);
        return next;
      }),
    );

  const streamChanges: Stream.Stream<AtumWorkSettings> = Stream.unwrap(
    ensureLoaded.pipe(
      Effect.andThen(Ref.get(stateRef)),
      Effect.map((initial) =>
        Stream.concat(Stream.make(initial), Stream.fromPubSub(pubsub)),
      ),
      Effect.orElseSucceed(() =>
        Stream.concat(Stream.make(DEFAULT_ATUM_WORK_SETTINGS), Stream.fromPubSub(pubsub)),
      ),
    ),
  );

  return AtumWorkSettingsService.of({
    start,
    getSettings,
    updateSettings,
    streamChanges,
  });
});

export const layer = Layer.effect(AtumWorkSettingsService, make);

export const layerTest = (initial?: Partial<AtumWorkSettings>) =>
  Layer.effect(
    AtumWorkSettingsService,
    Effect.gen(function* () {
      const stateRef = yield* Ref.make<AtumWorkSettings>({
        ...DEFAULT_ATUM_WORK_SETTINGS,
        ...initial,
      });
      const pubsub = yield* PubSub.sliding<AtumWorkSettings>(64);
      return AtumWorkSettingsService.of({
        start: Effect.void,
        getSettings: Ref.get(stateRef),
        updateSettings: (patch) =>
          Effect.gen(function* () {
            const current = yield* Ref.get(stateRef);
            const next = applyAtumWorkSettingsPatch(current, patch);
            yield* Ref.set(stateRef, next);
            yield* PubSub.publish(pubsub, next);
            return next;
          }),
        streamChanges: Stream.unwrap(
          Ref.get(stateRef).pipe(
            Effect.map((current) =>
              Stream.concat(Stream.make(current), Stream.fromPubSub(pubsub)),
            ),
          ),
        ),
      });
    }),
  );

export const getAtumWorkSettingsOrDefault = Effect.gen(function* () {
  const service = yield* Effect.serviceOption(AtumWorkSettingsService);
  if (service._tag === "None") {
    return DEFAULT_ATUM_WORK_SETTINGS;
  }
  return yield* service.value.getSettings.pipe(
    Effect.orElseSucceed(() => DEFAULT_ATUM_WORK_SETTINGS),
  );
});
