# Work W2a write and recovery review

REQ-WORK-COWORK-UPGRADE-01, based on 0e8ecf166e. This is a local review checkpoint. The coordinator owns integration.

The unreleased Atum migration 006 tracks pending temp paths separately from the replay log. This lets startup clean up an interrupted save before preparation or after rollback has durably deleted the prepared record, without scanning Code workspaces. A pending temp also records the root used for the write and any live hold the write will settle. SQLite must accept FULL before a durable transaction runs. Startup and subsequent hourly write activity prune expired completed records while retaining the newest 512 and unresolved holds.

Replacements use atomic rename. Exclusive creation publishes the complete staged inode with link(2), syncs the directory and removes the temporary name. A crash in that interval leaves two names for the same inode, which recovery recognizes as a published create. History always uses an exclusive clone or copy and retries name collisions. Restore retries consult the committed record even after the ring evicts their source.

A socket may serve several threads. The broker checks the thread, queue and editor identity at handoff, serializes competing assistant mutations, and restricts save proof to the same path. The mounted Word editor answers flush and dedup requests on the existing connection runtime. W2a Word replacements are file-backed. Engine-native application is a later studio capability. Manual RPC saves report an opaque edit when the engine supplies no finer summary. The cursor advances only through a contiguous batch that actually fit in a delivered provider context.

Local pre-commit verification used Homebrew Node 24, the repository Vite+ binary, SQLite restart and fault-injection tests, the server suite including phone watchers in a fresh temporary directory, web unit and Chromium suites, package typechecks and repository lint. Repeat the complete matrix on the stacked commit, including the Code parity gate and fork surface. The web test configuration regenerates the icon module. Formatting it with the pinned formatter restores the checked-in bytes.
