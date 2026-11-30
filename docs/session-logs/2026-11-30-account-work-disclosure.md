# Account access disclosure in Work

Atum Work shares the owner's connected Google account and Atum chats with
provider threads. The Connect consent page shows that consequence for a
thread-capable grant, including one whose access comes from a sign-in code.
Pairing link creation shows it when the selected permission allows thread
operations. Linking a machine discloses the same consequence for threads
started on an Atum Work host. The disclosures do not change grant scopes.
The shared link access picker applies the same condition in single-machine,
batch, and in-chat link flows. Read-only grants omit the disclosure.

This branch starts at Work runtime branch revision `8ceb08eaff`. Desktop
0.20.56 bundled Work `bba30e57d0`, which predates this copy. Include the
branch in the runtime package pinned by the Desktop 0.20.57 test build.

The changed TSX passed a TypeScript transpile pass and `git diff --check`.
The shared Desktop dependencies lacked `vite-plus`. The existing GT command
shim in the Work checkout pointed to an absent pnpm package. Work's integrated
UI test and generated translations need the Work dependency tree at assembly.
Confirm the disclosure on thread-capable pairing and Connect prompts, then
check the read-only choices. No app was started from this checkout.
