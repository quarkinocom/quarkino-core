<!--
Title format:  T<milestone>.<n> — <imperative summary>
Labels:        type::task · status::* · area::* · effort::* · priority::* · persona::* (one per lens that applies)
Milestone:     set it. A task without a milestone is not scheduled work.
Generated from docs/milestones/M<x>-<slug>.md by scripts/gitlab/create-issues.mjs — the doc is the source of truth.
-->

## Goal

<!-- One or two sentences: what changes and why it matters. Lead with the outcome, not the mechanics. -->

**Refs:** <!-- IDEA-*/BUG-* ids, related issues, the breakdown section -->
**Personas:** <!-- 🔒 security · 🌐 api · 🗄️ data · ⚙️ devops · 👨‍💻 dx · 🧪 qa · 📊 product · 🔔 notifications -->
**Breakdown:** `docs/milestones/M<x>-<slug>.md`

## Current state

<!-- What the code does today. Name real files, functions and config keys — never a guess. -->

## Target state

<!-- What it should do after this task. -->

## Affected files (likely)

<!-- Paths. It is fine for this to be incomplete; it is not fine for it to be invented. -->

## Sub-tasks

- [ ]
- [ ]

## Acceptance Criteria

<!--
Numbered, binary, testable. Cover: happy path · every failure path · edge cases ·
security posture · non-functional. Given/When/Then wherever it clarifies.
Every AC must be coverable by at least one unit or integration test.
-->

1.
2.
3.

## Definition of Done

- [ ] All ACs verified by tests (unit + integration where it applies)
- [ ] Green gate: `npm run typecheck && npm run lint && npm run format:check && npm test && npm run build`
- [ ] 🔒 Security cleared (or "no security-relevant change" stated explicitly)
- [ ] Docs updated (`docs/*.md`, OpenAPI) and the MCP note / memory if the state changed
- [ ] No AI trace anywhere (commits, code, issue)
- [ ] Style matches the neighbouring files (our handwriting)

## Test notes

<!-- Unit vs integration; the scenarios that must exist. The negative cases are the point. -->

## Risks / edge cases

<!-- What could go wrong, and what a reviewer should look at hardest. -->
