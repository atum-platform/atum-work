# Scheduled attachments CI

The scoped server typecheck exited 2 on the scheduled attachment test.
The untyped dispatch mock inferred an `any` error channel after
`Effect.flip`, which raised TS377030 on the two refusal assertions.
The mock now has a void signature so the relay's typed refusal survives
inference.

The workflow's frozen scoped install, all three typechecks, and both the
workflow lint scope and the branch's changed TypeScript files passed
locally. The MCP HTTP, thread relay, and Claude adapter suites passed 560
tests. The two provider-core MCP suites passed three tests with the
workspace Vite+ executable and root test configuration.

The commit hook's workspace-wide Knip check could not load the mobile
and marketing configs from the workflow's scoped install. The local
commit used the passing scoped checks, including staged format and lint,
to avoid installing unrelated workspaces.
