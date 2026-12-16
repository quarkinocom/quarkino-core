# TypeScript 7 — blocked on typescript-eslint peer support

> Carried over from the previous tracker: issue 128, opened 2026-08-21. Milestone: Backlog & Tech-Debt. Labels: area::dx, effort::S, persona::dx, priority::low, type::chore.

## What

TypeScript 7 is blocked by the lint toolchain, not by this codebase.

`typescript-eslint@8.67.0` — the newest published version, and every `8.67.1-alpha.*` — declares
`peerDependencies.typescript: ">=4.8.4 <6.1.0"`. Installing TypeScript 7.0.2 and running `npm run
lint` does not warn, it **refuses outright**:

```
Error: typescript-eslint does not support TS 7.0.
    at node_modules/typescript-eslint/dist/index.js:52:11
```

Since the gate runs `eslint . --max-warnings=0`, that makes the green gate unrunnable.

## What was already checked, so it does not need re-checking

**The codebase itself is TypeScript 7-ready.** With `typescript@7.0.2` installed,
`npm run typecheck` (`tsc -p tsconfig.build.json --noEmit`) exits **0** across all 900+ source
files — no errors from `verbatimModuleSyntax`, `NodeNext` resolution, or anything else. The blocker
is purely the ESLint integration.

## What unblocks it

A `typescript-eslint` release that admits TypeScript 7 in its peer range. Nothing else is needed on
our side as far as the type-checker can tell.

## Do not

Do not force it with `--legacy-peer-deps` or `--force` and carry on. The failure is a hard `throw`
inside `typescript-eslint`'s entry point, so lint would be entirely dead rather than merely
degraded — and with CI currently unable to run at all, lint is one of the few gates actually being
enforced.

## Acceptance Criteria

1. `typescript` is 7.x in `package.json` and the lockfile.
2. `typescript-eslint` is at a released version whose peer range admits that TypeScript. No `overrides` or `--legacy-peer-deps` works around the range.
3. Every tsconfig the gate's `typecheck` reads compiles with no new suppression.
4. The built server boots and the full suite passes on the new compiler.

## Definition of Done

- [ ] `typescript-eslint` publishes a version whose peer range admits TypeScript 7
- [ ] `typescript` moves to 7.x with that version
- [ ] Green gate: typecheck, lint, format:check, test, build
- [ ] No AI trace
