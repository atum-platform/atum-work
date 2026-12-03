# Picker kit artifact, 2026-12-03

This build lane produces the unchanged Work #29 React-peer picker kit for the
Desktop consumer. It checks out exact source c0a249fe, installs the locked
dependencies, runs Work's bare-host tests and retains the generated files,
notices, source commit and digests for Desktop's pin. The workflow belongs on
an isolated branch and does not participate in the Work 0.1.27 runtime build.

Local frozen installation stopped at missing offline npm metadata. The
coordinator owns the hosted build and artifact verification.
