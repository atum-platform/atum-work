# Work sign-in confirmation, 1 January 2027

The sign-in page combines an emphasized label and a plain suffix. The
existing text substitutions changed the title and instructions while the
heading still named the upstream app. One counted archive substitution
now changes the heading. A regression test checks the composed server
source after the Work service overlay. No upstream files, registration
values, redirects or stored account data changed.

With Node 26.14.0 the assertion failed before the new rule. Regenerating
the map produced identical bytes to the candidate. The six brand tests
and then all 30 cases in the following selection passed. The type check
covered 5,133 files. The workflow lint selection also passed.

```sh
node scripts/atum-work/brand-map.mjs
node scripts/atum-work/brand.mjs --check atum-work/brand.json
node --test --test-concurrency=1 scripts/atum-work/{fork-surface,fork-check,code-mode-gate,brand,service-overlay}.test.mjs apps/server/scripts/work-service-trust.test.mjs
vp exec effect-tsgo vp check --no-fmt --no-lint apps/server apps/web scripts
```

In a disposable branded server with a loopback provider, run the
`CodexChatGptAuth` tests with the branded registration expectation.
Capture the first successful callback body. Check the title, the
`<strong>Atum</strong> Work` heading, the instructions and return link.
Open the previous saved registration, reconnect, switch accounts and
sign out. The temporary extended suite passed 42 cases, including a
reopen that needed no token exchange. The checked-in test covers the
heading at build time. This exercise used no live account or hosted
provider and does not establish release or subscription eligibility.
