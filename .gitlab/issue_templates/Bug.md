<!--
Title format:  BUG-<area>-<n> — <what is wrong, not what to do about it>
Labels:        type::bug · status::* · area::* · priority::* · persona::security when it is a security bug
-->

## What happens

<!-- The observed behaviour. Facts only. -->

## What should happen

## Reproduction

<!-- Exact steps, request bodies, config and state. A bug nobody can reproduce gets fixed by accident. -->

1.
2.

**Environment:** <!-- branch/commit, Node version, config keys that matter -->

## Evidence

<!-- Logs, the failing assertion, the audit row, a screenshot. Redact secrets before pasting. -->

```

```

## Blast radius

<!-- Who is affected, whether data or money is at risk, whether it is exploitable. -->

## Root cause

<!-- Filled in once known — `file:line` and the reasoning, not just the patch. -->

## Fix

- [ ] 🔴 **A reproducing test first**, failing before the fix and passing after
- [ ] The fix itself
- [ ] Regression guard so it cannot come back silently
- [ ] Docs/MCP note updated if behaviour changed

## Definition of Done

- [ ] The reproducing test exists and is in the suite
- [ ] Green gate: `npm run typecheck && npm run lint && npm run format:check && npm test && npm run build`
- [ ] 🔒 If security-relevant: impact assessed and stated in the MR
- [ ] No AI trace
