## Summary

`npm run typecheck` runs four TypeScript projects, and none of them read the **52 test files that
live beside the code under `src/`**. Vitest ran them; `tsc` had never compiled one. Bringing them in
surfaced **26 real type errors**, and the guard that should have caught the gap had a granularity
hole that this branch closes.

Closes #549.

## How the gap existed

Each rule was individually sensible:

| project                                        | why it missed them                                                  |
| ---------------------------------------------- | ------------------------------------------------------------------- |
| `tsconfig.build.json`                          | `exclude: ["**/*.test.ts"]` — correct; tests must not reach `dist/` |
| `tsconfig.test.json`                           | `include: ["test/**/*.ts"]` — the other test tree                   |
| `tsconfig.scripts.json` / `tsconfig.seed.json` | different trees entirely                                            |

Nobody wrote the rule that covers a test file living under `src/`, and 52 of them exist. The
`exclude` line dates to the phase-scaffolding commits, so this was true from the beginning rather
than a regression.

## Why the existing guard did not catch it

`test/unit/typecheck-coverage.test.ts` already asserted exactly this rule — it was written for #528
and the `scripts/` recurrence, and its reasoning is right. It checked coverage **per top-level
directory**, and never read `exclude`. `src/` is covered, so it passed while a per-file exclusion
inside `src/` hid 52 files.

The fix extends that test rather than adding a second one: it now asks **TypeScript itself** which
files each project resolves (`ts.parseJsonConfigFileContent`, so `exclude`, `files` and glob
semantics are the compiler's own) and compares that set against what `vitest.config.ts` runs. Any
file vitest executes and no project compiles fails the test **by name**.

Verified against the broken state: removing `src/**/*.test.ts` from the include fails with
`src/lib/crypto/secret-box.test.ts` named in the message.

## The 26 errors

Twenty-four were strictness noise — indexing without narrowing, fixed with the repo's existing
`[0]!` idiom (139 prior uses in `test/`), each behind an assertion that already establishes presence.
Two were real:

**`src/services/catalog/campaign.test.ts`** — M38 added `productUnitId` to `AuthoredPrice`. This
helper was the one site that missed it, and the M38 session said so in its report: the change _should_
have been a compile error and was caught by running the suite instead. Now it would fail at
`typecheck`.

**`src/models/user/admin-user.mappers.test.ts`** — the `User` fixture was missing **thirteen columns**,
and this is the one worth reading. The file's whole claim is that the admin DTO never carries a
secret. Four of the missing columns ARE secrets — `emailVerificationTokenHash`,
`pendingEmailTokenHash`, `twoFactorSecret`, `twoFactorPendingSecret` — so the test was asserting "no
secrets leak" against a user that did not _have_ those secrets. A mapper leaking any of the four
would have passed.

The fixture is now complete, and the assertion is a named `SECRET_COLUMNS` list checked by key **and
by value** at any depth. Verified against broken code: leaking `twoFactorSecret` from the list mapper
now fails both tests, naming the column. Before this branch, that leak passed silently.

## One config change

`eslint.config.js` — the `_name` convention for a deliberately unused argument is the house rule in
the `src` block and was never repeated in the block covering test files. That mattered here because
giving `vi.fn` a non-empty `mock.calls` tuple requires declaring typed parameters the mock does not
use; without the pattern those are lint errors in test files and fine everywhere else.

## Testing & verification

`typecheck` 0 · `lint` 0 · `format:check` clean (the usual uncommitted `99-notes.md`) ·
`gen:inventory:check` 0 · `gen:bundles:check` 0 · full suite **482 files / 4111 tests, EXIT=0**
(4110 before — the new coverage assertion).

Two guards verified against deliberately broken code, described above.

## Behavior / compatibility

No runtime change. Tests, one tsconfig include, one eslint rule.

## Security 🔒

The `admin-user.mappers` fixture is a security fix in substance: an assertion that four secret columns
never reach an admin DTO now has those columns to assert about.

## Reviewer guide

Start at `test/unit/typecheck-coverage.test.ts` — the new `it` block and the two helpers under it.
Then `src/models/user/admin-user.mappers.test.ts`.

## Refs

Closes #549. The `AuthoredPrice` error was predicted by the M38 session's report on 2026-08-30.
