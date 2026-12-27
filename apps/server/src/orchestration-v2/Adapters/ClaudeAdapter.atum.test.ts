import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as ClaudeAdapter from "./ClaudeAdapter.ts";

describe("ClaudeAdapter Atum unattended policy", () => {
  it.effect("accepts only missing or empty remote policy for unattended Claude", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      const file = path.join(home, "remote-settings.json");
      const check = () => ClaudeAdapter.hasRemoteClaudePolicy(fs, file);
      assert.isFalse(yield* check());
      for (const raw of ["{}", " \t{\r\n } "]) {
        yield* fs.writeFileString(file, raw);
        assert.isFalse(yield* check());
      }
      for (const raw of [
        '{"key":false}',
        "[]",
        "true",
        "0",
        "null",
        '""',
        "",
        "{",
        "{}{}",
        "{,}",
      ]) {
        yield* fs.writeFileString(file, raw);
        assert.isTrue(yield* check(), raw);
      }
      yield* fs.remove(file);
      yield* fs.makeDirectory(file);
      assert.isTrue(yield* check());
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
