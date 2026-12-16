<!--
Title format:  <imperative summary>
Labels:        type::chore (or type::docs) · status::* · area::* · effort::*
-->

## What

<!-- The change, in one or two sentences. -->

## Why now

<!-- Housekeeping without a reason accumulates. Name the thing it unblocks or the risk it removes. -->

## Scope

- [ ]
- [ ]

## Out of scope

<!-- What this deliberately does not touch. -->

## Definition of Done

- [ ] Green gate: `npm run typecheck && npm run lint && npm run format:check && npm test && npm run build`
- [ ] Docs updated where the change is user-visible (label `new-dependency` if a package was added or pinned)
- [ ] No AI trace
