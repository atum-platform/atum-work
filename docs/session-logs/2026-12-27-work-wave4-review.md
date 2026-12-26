# Atum Work 0.1.55 Wave 4 review

Reviewed `9fb9eb7a4a..b22cbc680f` against the v0.1.17 pin. The review fixes stay in fork-owned files.

## Company settings and tunnel

A settings write can include both a patch and an instance mutation. The old preflight applied them in reverse order and could accept a second ACP instance. A real settings-layer test reproduced the accepted write. The company wrapper now extends the native managed-provider write check under the existing semaphore, after normalization and before persistence. It returns the standard locked-setting error for a refused write. The trusted launch overlay remains confined to returned snapshots, updates and streams.

Node also emits request close after draining a complete request while its response is open. Only incomplete request closure or response closure cancels the event wait. Tests check successful completion, both disconnect paths and listener removal.

## Verification and handoff

The previous CI catalog filter selected two skipped tests and exited successfully. The Work workflow now runs both the upstream suites and Atum sidecars for the catalog, MCP HTTP and server settings.

The 338 Wave 4 anchors matched once each on stock and branded inputs. All 36 transformed files matched the prior implementation apart from deferred OfficePages scrolling. The fork and license checks and Code-mode parity passed. Cold and warm Work builds succeeded. A pruned arm64 staging probe ran a PTY, clonefile and Koffi, loaded Metal transcription and Cursor's Node and Bun exports, and validated five decoded CJK font digests.

Five FilePreviewPanel Chromium failures in Work mode also reproduced on the base commit on macOS. They concern Control-Home caret placement, two Markdown mock-call expectations and two refresh-button lookups. The focused Work preview and Code parity tests passed. Signed archive and speech-model smoke checks remain release tasks.
