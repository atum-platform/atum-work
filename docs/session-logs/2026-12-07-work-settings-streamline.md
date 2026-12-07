# Work side of REQ-SETTINGS-STREAMLINE-01 (S1, S2, S3, S5)

Built on `feat/work-settings-streamline` from `feat/work-runtime-0.1.16` @ `0620bfc32b`. Durable notes:
`docs/work-settings-streamline-1207.md`.

Work's gear asks Atum for Settings › Work. Work's settings pages, framed by Atum, are titled Work
preferences and have one exit: host Back runs the dialog's own dismissal (save on blur; decline while a
nested or saving editor is open) and reports once the close has landed. Provider setup opens one focused
editor on an explicit machine, and its way back survives a sign-in reload. "Follow Atum" and "Machines &
access" label inherited or overlapping controls. Everything is gated on the Atum build and on the host's
bridge members, so standalone T3 and older Desktop builds are unchanged.

Decisions: the bridge member is `openSettings` and the guest helper is `openHostSettings`, as in the plan.
`machine: "local"` uses `localEnvironmentIdAtom`, not only the primary, so a missing primary still resolves
to the host environment. When nothing resolves, every scope axis is named empty so no remote scope is
retained. Usage's modal never registers a close request or reports. About's version section is titled Work
(plan S5), which the task brief did not list.

Verified locally: typecheck, lint, fmt, knip, 124 focused tests in both builds, both production builds.
`check:changed` needs Node 26 and could not run on this Mac. State: built, not live. It waits on the Desktop
side, a Work runtime release and the Desktop pin bump.
