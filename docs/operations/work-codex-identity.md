# Work archive identity

| Path                    | Behavior                                                                                             |
| ----------------------- | ---------------------------------------------------------------------------------------------------- |
| CLI child               | Work sets `CODEX_INTERNAL_ORIGINATOR_OVERRIDE` last, even with a conflicting instance or host value. |
| App-server              | The initialize request gives both client name and title as `Atum Work`, with the archive version.    |
| Dynamic managed sign-in | Only `agent_name_hint` changes to `Atum Work`. The provider controls the approval screen.            |
| Registered profile      | Keep its saved client ID and existing hint and retry behavior. Reconnecting may require consent.     |
| Refresh and handoff     | Keep existing rotation, subject and scope checks. Keep each computer's environment ID.               |

Build only in a clean, disposable source tree. The map checks the original
provider sources, the planned replacements and the applied build inputs.
The build restores original bytes on exit. Source runs retain the upstream
identity. Leave saved profiles, approvals and login state alone.

Use the [archive checks](../../scripts/atum-work/README.md) before pinning.
The macOS test starts a fresh server, then another in a separate home with
a signed-out fake Codex binary. The servers run with outbound connections
limited to loopback. The second must complete the app-server handshake. The
probe covers neither interactive login nor unattended permission. A current
subscription and a previous connection alone grant no document or team access.

A failed candidate stays unselected. Keep the previous archive, profile store
and runtime selection available. A release, provider approval, any live
request and changes to Desktop's pin are separate decisions.
