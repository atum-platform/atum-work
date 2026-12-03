# Antigravity model list stays whole across turns

Owner report (12-01): after picking Gemini 3.8 Flash for a cloud agent and
running one turn, the Antigravity rail in the model picker showed exactly one
model (Gemini 4 Hydrogen).

## Root cause

The picker's Antigravity rows are the Work server's native provider snapshot
(`server.getConfig` providers, projected by the desktop into the plan
catalog). `AntigravityProvider` rebuilt that snapshot's `models` from
whatever the latest ACP session reported, for every session:

- `onSessionStarted(started, cwd)` replaced `models` with the setup result of
  each thread session, including a resumed one.
- `onConfigOptionsUpdated(configOptions)` replaced `models` with the options
  of the `model` select in each config update, and a turn's own model switch
  produces one.

A thread session sees the catalog from its own point of view, so it can list
only the models it holds. One such report replaced the account's list, and the
desktop projection trusted any non-empty list, so the short list reached the
picker until the next catalog probe.

Evidence from the owner's Mac (Work server trace, UTC): the cloud agent's
turn on `gemini-3.8-flash` started five thread sessions between 16:27:07 and
16:27:36, and each failed in `applyAntigravityAcpModelSelection` with
"Antigravity model 'gemini-3.8-flash' is unavailable for this Google account".
That error is only raised when the session's own model list lacks the model.
`AntigravityAdapterV2` calls `onSessionStarted(started, cwd)` right after
`session/new` and before the model selection, so each of those five sessions
had already replaced the picker's list with its own. The desktop log shows a
Work plan read at each of the same seconds. The provider event logs redact
payload contents, so the exact list in each session is not recorded.

## Still open

Why the thread session's own list lacked `gemini-3.8-flash`, which the catalog
probe lists, is not known. Candidates: availability that depends on the
account's current quota, or on the client identity the session presents. The
fix keeps the picker whole; a turn on a model the session cannot use still
fails with that message. One unredacted `session/new` result from a thread
session would settle it.

## Fix

`mergeAntigravityModels` in `AntigravityProvider.ts`. A session with a
workspace (a thread) now merges into the known list: it can add a model or
refresh its thinking levels, never remove one, and never moves the default.
The catalog probe has no workspace and stays authoritative, so a model the
account loses still leaves the list on the next probe.
`AntigravityDriver.ts` passes the session's workspace through on config
updates.

## Verification

- `AntigravityProvider.test.ts`: 28 tests pass, including the thread session
  with only its own model (both the config update and the resumed session),
  the probe replacing the list, and the merge rules.
- Format check and the server typecheck show no errors in the touched files.
- The wider `src/provider/Drivers` run had two `ClaudeSkills.test.ts`
  failures from this Mac's skills directory (`EEXIST`); they do not touch this
  change.
- Lint could not load its plugin from the scoped install, so it was not run.

## Follow-up

The desktop pins the Work runtime, so the fix reaches the installed app with
the next runtime pin. Until then, a provider refresh or restarting the Work
sidecar brings the full list back.
