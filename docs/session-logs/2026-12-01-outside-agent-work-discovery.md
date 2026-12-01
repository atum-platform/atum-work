# Outside-agent Work discovery and handoff

The MCP catalog leads with language clients can recognize in a chat request.
Project lookup and active-thread search cover project status and recent changes.
The launch, wait and read descriptions show how an outside agent with operating
access hands a task to a coding thread in a selected project and verifies its
result. The initialize response carries the same route in server instructions
for clients that consume it. Work presentation uses its existing tool aliases.

The registered catalog tests assert the description cues, advertised handoff
arguments, and the absence of caller-bound delegation for an outside client.
The protocol test reads instructions from the initialize response. The six
descriptions add 406 UTF-8 bytes to the serialized Work tool list. The
Hermes catalog fixture found the expected project and thread tools for
“Work project status,” “what changed,” “how’s the project going,” and
“fix or build something in a repo.”

The focused Vitest run needs this workspace's dependencies. A local retry
with the installed Vite+ binary reached configuration and failed on missing
modules. Disk space was below the workspace's install floor.
