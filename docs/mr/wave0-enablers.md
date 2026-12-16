## Summary

The four **Wave 0 enablers** from the 2026-09-14 triage — the items that go before the criticals because they change what every later fix can _prove_, not because they are urgent in themselves.

Closes **#1021**, **#1005**, **#761**, **#1014**.

Each is one commit. The order they were done in is the order of rising risk, and the last one is the only one that touched how tests resolve an actor.

## Key changes

|           | what it was                                                                                                                                                                                                           | what it is                                                                                                                                |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| **#1021** | The lane fast check was `typecheck && <area> && _meta/` — **no lint, no prettier**. Ten gate steps went red on `main` in the M30 round, across all five lanes, with nobody at fault.                                  | `npm run check:changed` — eslint + prettier over **this branch's own files**. Wired into both places the fast check is documented.        |
| **#1005** | `gen:inventory` throws on the **first** malformed scenario document and exits, so its error names one file when three are broken, and the generators group is `&&`-chained — one bad document takes three gate steps. | A `_meta/` guard that parses all 749 and reports **every** offender in one run.                                                           |
| **#761**  | The attribution log had been written per test file since `73a418cf`, recording slot, pid, database and Redis index. **Nothing read it.** The gate failed and said which _step_, never which _worker_.                 | The gate prints the report when the suite fails, and **computes the collision**: two processes holding one slot with overlapping windows. |
| **#1014** | `asAdmin(app, [caps])` resolved to the lowest **system role** granting them — and that role holds whatever else it holds. **25 of 39 capabilities (64%)** handed back an actor carrying 35+ nobody asked for.         | It mints a role holding **exactly** what is named, at the level the resolved role would have had.                                         |

## Why these four go before the criticals

**#1014 is the measuring instrument for Waves 1 and 2.** An over-privileged actor and a missing permission produce the _same status code_, and the difference is invisible in the output. The benign direction is a 403 that cannot fail. The dangerous one was nearly shipped as a security finding: a lane got 201 where it expected 403 on the profile-field definitions, because its `users:manage` actor was also carrying the `settings:manage` that surface gates on — a guard **red for the wrong reason**, and in a QA programme a red looks like success.

Every tenant-scoping and authorisation fix in the next two waves is tested with these actors.

## Testing & verification

|                            |                                                                                                                |
| -------------------------- | -------------------------------------------------------------------------------------------------------------- |
| gate                       | **10 of 10** — 1035 files, **13 702 passed**, 158 skipped                                                      |
| endpoint suite after #1014 | **258 files · 5795 passed · 150 skipped**, zero failures — the same test count as before the change, all green |
| new tests                  | 6 (`actor-holdings`) + 5 (`gate-attribution-report`) + 2 (`scenario-front-matter`)                             |

Every change was sabotaged and watched fail:

- **#1021** — an unused binding fails the lint half naming the file and the rule; a mis-spaced line fails the prettier half naming the file.
- **#1005** — two documents unquoted at once: the guard names **both**, `gen:inventory` names **one**. That is the issue's claim, demonstrated.
- **#761** — a deliberately failing test through a real suite-group gate run; the block appeared under `The gate failed at: test`.
- **#1014** — the old resolution restored: three cases go red and the message is the defect in one line, `expected [ 'audit:read', 'cases:manage', …(35) ] to deeply equal [ 'users:manage' ]`. The other three stay green, correctly — they are about `super_admin`, `developer` and the privilege cliff, none of which that change touches.

## Three things found by running the work rather than reading it

1. **`check:changed`'s first version had the defect it exists to prevent.** It asked only `git diff BASE...HEAD` and reported a clean tree while every change sat uncommitted — a check that examines nothing and says so in the language of success. It now unions committed, unstaged, staged and untracked.
2. **The attribution report was unreadable on its first real run.** Vitest forks a process per test _file_, so each slot had ~346 pids and the report printed all of them on one line, three times, burying the only sentence that mattered. It counts them now.
3. **#1014's fallout had a fourth layer the issue did not name.** `asDeveloper(app)` was `asAdmin(app, [...DEVELOPER_CAPABILITIES])` — asking for a **role** with a capability list. A developer is a tier; a test using it to delete a system role needs `roles.destroy`, which comes from `users:manage`, not from anything developer-only.

## 🔴 #1014 surfaced a live defect — filed as #1074

The first gate run was red where the endpoint suite had been green: five tests in `test/integration/submissions-export-migration.test.ts`, a directory no area run reaches.

Attributed before repairing — with the old `asAdmin` that file passes 9 of 9, with the new one it fails 5 — and the failure was a **400, not a 403**, which is why it needed reading rather than guessing:

> This export carries no personal columns, so it takes no reason.

The export's _shape_ depends on what the caller holds. Without `personal_data:export` there are no personal columns, and `form-submission.controller.ts` supplies a hard-coded `LEGACY_ENDPOINT_REASON` unconditionally — so a reason arrives for an export that no longer has any, and the gate refuses it.

The test now names the capability it always depended on. **But the 400 turned out to be reachable by a shipped role**, not only by the fixture:

|                            | reaches the URL (`forms.view`) | may export personal columns |
| -------------------------- | ------------------------------ | --------------------------- |
| `editor`                   | ✅                             | ❌ **← 400, every time**    |
| `super_admin`, `developer` | ✅                             | ✅                          |

The endpoint works for exactly the two broadest roles and is permanently broken for the one narrow role that can reach it. Every step is individually correct; the combination is not. Filed as **#1074** with three candidate answers — not fixed here, because choosing between them is a product decision.

That is the class of defect #1014 said was hiding: not a test that was too strict, but a product refusal nobody could see because every test actor was over-privileged.

## 🔴 `asAdmin(app, [])` was a different actor from `asAdmin(app)`, 40 levels apart

Not in the issue, and found while checking the issue's own call-site count.

`roleGranting([])` runs `[].every(...)`, which is vacuously true, so it returns `ROLES_BY_PRIVILEGE[0]` — **`editor`, level 40**. The zero-argument form went to `super_admin`, level 80. The two spellings of _I am naming nothing_ produced actors 40 levels apart, and nothing said so.

The fix keys on `capabilities.length === 0`, so **46 call sites across 13 files move from `editor` to `super_admin`**, concentrated exactly where it sounds worst:

| file                                             | sites |
| ------------------------------------------------ | ----- |
| `test/endpoint/admin/permission-explain.test.ts` | 13    |
| `test/endpoint/roles/grant-expiry.test.ts`       | 7     |
| `test/endpoint/admin/permissions.test.ts`        | 6     |
| `test/endpoint/admin/remark-mentions.test.ts`    | 6     |
| nine others                                      | 14    |

The suite is green at 13 702, and **green is the right answer here for a reason that is checkable rather than assumed**: in every one of the 46, the `asAdmin(app, [])` actor is the **caller**, and the subject is built separately with `adminWith(…)` or `asBareAdmin(app)`. Widening a caller cannot flip a case that expected a pass, and no case expected a refusal from it — one that did would have gone red.

The line worth keeping is `test/endpoint/admin/permission-explain.test.ts:112`:

```ts
const asker = await asAdmin(app, []); // super-admin: may ask about others
```

The comment says super-admin. For as long as that line has existed the asker was an `editor`, the file was green, and so nobody asked. This makes the code say what its comment already claimed.

One assertion is now untestable-by-construction rather than wrong. `grant-expiry.test.ts:326` accepts `[403, 409]`: an `editor` caller could reach it by rank (403), a `super_admin` reaches it by the real conflict (409), and both sit inside the accepted set. Pre-existing, not introduced here — recorded so it is not later discovered as a regression.

### The issue's counts, reconciled

```bash
git grep -hoP '(?<![A-Za-z])asAdmin\(app, \[[^\]]*\]' main -- test/endpoint \
  | sed 's/asAdmin(app, //' | sort | uniq -c | sort -rn
```

**505** occurrences; minus the 46 empty lists and the one variable `[cap]` the issue already excludes, **458** — sixteen more than the issue's 442. Not a lines-vs-occurrences artefact (505 occurrences on 505 distinct lines, none carrying two calls); the original sweep cannot be reconstructed, so the honest statement is that the two disagree and not why. The concentrated trio is **174**, not 172. The claim that held exactly is **15 distinct lists**, once `["settings:manage", "users:manage"]` and `["users:manage", "settings:manage"]` are read as one set. None of the issue's conclusions rest on these counts.

## Behaviour / compatibility

**No `src/` behaviour changes.** Three of the four are tooling and test-harness; #1014 changes only how _tests_ build an admin actor. No migrations, no config, no env vars, no API contract movement — `spec:diff` is clean and no `breaking-change` label is owed.

Inside the harness one thing does move, and it is not cosmetic: 46 call sites written `asAdmin(app, [])` change actor from `editor` to `super_admin`. The section above says why the suite is green and why that is the right answer rather than a lucky one.

## Security 🔒

Indirect and in the right direction. #1014 removes a class of test that passes for the wrong reason on permission boundaries, which is the surface Waves 1 and 2 are about. Nothing in this branch grants, widens or relaxes a real permission.

## Reviewer guide

Start with **`test/helpers/actors.ts`** — the `asAdmin` docblock carries the whole argument, and the level-preservation decision is the one worth disagreeing with if you are going to disagree with anything.

Then **`test/harness/actor-holdings.test.ts`**, in particular its last case: if someone flattens `ROLES_BY_PRIVILEGE` so the privilege cliff closes, the equality assertions keep passing while the hazard they exist for is gone. That case fails instead, and says to re-read #1014.

## Refs

Closes #1021, #1005, #761, #1014. Plan: `docs/milestones/issue-triage-2026-09-14.md`.

**#761 AC 1's first branch is not met and this does not claim it.** The two original runs were never reproduced and their logs are gone with `/tmp`. What changes is that a third occurrence is _attributable_ instead of guessed at. AC 1's second branch — "the suite is shown to be resistant to the suspected collision" — was already met by `worker-isolation.test.ts` for both Postgres and Redis, and local media storage turns out to be isolated per **test**, not merely per worker.
