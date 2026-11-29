# Conversation relay threads

The conversation relay calls `t3_thread_launch` with `scratch: true` and
`hidden: true`. Scratch supplies the workspace. The optional visibility flag
is stored at creation and drives the lists shared by Work's desktop, web and
mobile clients. The thread keeps its ordinary runtime lifecycle and remains
addressable by ID under the caller's existing permissions. The flag is a
presentation setting.

Use the runtime with this launch option before rolling out the matching
relay client. Older threads retain their original visibility. Ordinary
delegation continues to use T3's task relationships and listing rules.

When an assistant's relay reports a pending approval on the bound Mac,
**Open Work** opens that operation's provider thread and run in the Mac's
signed-in Work view. The view checks that the run is still active and has a
pending approval before opening the thread. Review requires the existing
orchestration operate scope and follows the original run ID.

Work names the permission mode in T3's permissions control, including the
project's default. During a live Work turn the control shows the thread's
current mode. The assistant chat remains the place to send a follow-up on a
relay conversation. Work uses T3's native approval choices and dispatches
each decision against the displayed request ID. Stop targets the displayed
run when its ID is known and holds the queue through T3's interrupt command.

The review link requires matching Desktop and Work builds. Verify the Work
entry point with the tagged browser scenarios in `ChatView.browser.test.tsx`
using `VITE_ATUM_WORK_BUILD=1`. They exercise both a visible provider thread
and a hidden relay thread through the existing typed RPC client. Hermes
approvals remain on their existing session-bound approval protocol. Native
Mac biometric approval continues at the device capability boundary. An
installed test of a risky provider action is still needed to establish
Touch ID coverage for T3's own provider approvals.

Local verification used the Work CI dependency filters. Scoped typecheck,
lint, browser, and server checks passed. The repository-wide Knip hook
requires Mobile and Marketing dependencies outside those filters. The local
commit used the hook's one-time skip after staged formatting, lint, and
secret scanning passed.
