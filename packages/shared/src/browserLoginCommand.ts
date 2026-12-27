import * as Effect from "effect/Effect";
import * as ChildProcess from "effect/process/ChildProcess";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

// Login and installation output can contain browser codes and account identifiers.
export function runBrowserLoginCommand<E>(
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
  command: string,
  args: ReadonlyArray<string>,
  options: { cwd: string; env: NodeJS.ProcessEnv; error: E },
): Effect.Effect<void, E> {
  const { cwd, env, error } = options;
  return spawner
    .spawn(
      ChildProcess.make(command, [...args], {
        cwd,
        env,
        extendEnv: false,
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      }),
    )
    .pipe(
      Effect.flatMap((child) => child.exitCode),
      Effect.mapError(() => error),
      Effect.flatMap((code) => (Number(code) === 0 ? Effect.void : Effect.fail(error))),
      Effect.scoped,
    );
}
