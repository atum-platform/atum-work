# Work tab default

The November 30 request is for the Work screen to open on Work when there is
no saved choice and to remember a user's later Code selection. Status is
implemented and verified locally, pending inclusion in a future Work runtime.

Desktop 0.20.56 bundles Work 0.1.24 at `bba30e57d0`. Its project service wrote
an automatic Code override for Git worktrees in `ProjectService.ts:594`. The
Work client resolved that override and published it to the desktop switch.
Project creation now leaves the setting unset and uses the existing Work
default. Scratch bootstraps through the same project service. The existing
settings writer still saves the user's choice. Old automatic overrides and
explicit choices share the same representation, so existing values are kept.
The installed session that prompted the report was outside this verification.

The regression failed on the original service with `code` where it expected
`work`. With the fix, 40 server tests and 25 shared settings tests passed, along
with the server typecheck, targeted lint, and formatting checks. The server test
run used the canonical macOS temp path for the symlinked Scratch fixture.
Dependencies were hard-linked from the local pnpm store with network and install
scripts disabled.
