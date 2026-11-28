# Cloud browser relay

Atum's TEST agent uses Work for the selected Claude or Codex subscription and
S2 for browser and computer tools. An authenticated hidden scratch launch sets
`cloudBrowserRelay` and registers the S2 server through the existing relay
origin and authorization binding. Work persists the flag with the thread.

Launches and new sends require the S2 attachment. The provider start checks the
attachment again, including after a Work restart. A launch replay under the same
OAuth session can rebuild the in-memory registration before the next send.
Legacy relay threads keep their existing policy, so Atum starts a fresh thread
when the TEST switch changes the policy.

Restricted sessions receive the S2 MCP server and have no Work MCP credential.
This excludes Work's preview toolkit, direct Work tools and host account MCP
servers. Claude enables strict MCP configuration and Codex marks the S2
registration required. This is a policy for Work-supplied browser tools. It does
not change the provider's native tools, shell policy or ordinary Work threads.

Exercise each selected subscription against the paired Atum build with a
synthetic page marker. Confirm Work preview is absent, the marker appears on the
agent's S2 screen, and missing attachment and old Work builds fall back through
Atum before sending a model turn to Work.
