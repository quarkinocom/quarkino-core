# A file that names no endpoint is not thereby excused from the round-trip rule

Closes #1055

`conventions.test.ts` reads the method it applies the round-trip rule to out of the same `describe` titles the orphan rule reads endpoints from. A cross-cutting file names no endpoint by definition, so `methodsIn()` returned `[]` and the rule returned before it looked at anything.

That was never harmless. Fifteen of the eighteen declared files drive writes — `role-guards.test.ts` drives four verbs on the grant path, `impersonation-denylist.test.ts` all five — and none of them was under the rule.

## What this MR changes

`CROSS_CUTTING` entries become `{ methods, reason, noEffect? }`, and the rule applies to a declared file on the methods it declares. Five new checks, on top of the three #1027 left:

4. a declared file that drives a write must assert its effect, exactly as a file that names its endpoint must;
5. a method the file is **seen** to drive and does not declare fails;
6. a declaration with no methods fails — it would excuse the file and say nothing in exchange;
7. a `noEffect` on a declaration that drives no write fails;
8. a `noEffect` under 60 characters fails, like every other reason here.

## 🔴 Direction 5 uses an instrument this milestone has already rejected

Reading methods out of `app.inject` literals was measured as a coverage proxy earlier in M30 and returned **142 against a real 153**, because tests call through per-file helpers and the literal lives in the helper. #1055 records it as a closed door, and this MR does not open it: the scan may not **derive** `methods`.

It is used in one direction only. A scan that under-observes can say _"you drive this and did not declare it"_ and can never say _"you declared this and do not drive it."_ Its error direction is silence, so it nags and never lies.

Two of the eighteen are exactly the shape it under-reports and both declare more than it sees: `acting-organization.test.ts` funnels every request through a single `GET` helper, and `remark-mentions.test.ts` through a `POST`/`PATCH` pair.

## What applying the rule found

Exactly one of the eighteen goes red — and it is a **false positive**, which is the finding.

`auth/impersonation-session.test.ts` contains no round-trip marker at all. It is not a gap: the only write it drives is `POST /auth/refresh`, asserted to be **refused** — an impersonated session may not rotate itself into a long-lived one. Everything else is `GET /auth/me` and direct calls to `issueImpersonationToken`. It imports `resetDatabase` and `asUser` but never names `prisma`, so it has no marker to pass on and nothing to read back.

**A refused write and a query-shaped write are the same third value the rule has no way to say.** #1066 reached it from the endpoint side; this reaches it from the rule side. Hence `noEffect`: a reason, held to the same standard as the others, carried by one entry.

## Two of my own declarations were wrong

The eighteen reasons in !251 are mine, and the audit that produced this MR applied its own standard to them. Two carried a count that does not match the file:

- `roles/role-guards.test.ts` — _"the four guards on the grant path"_, enumerating four. The file has **five**: `describe("guard 5 — may A impersonate B (#154)")`. It landed in `e619630c` on 2026-08-26, **eighteen days before** the declaration was written — so the reason described the file's original commit title, not the file.
- `admin/capability-flags.test.ts` — _"Five surfaces"_. Three metadata reads, six distinct admin URLs, seven counting `/admin/search`. Five is not a reading that can be reconstructed.

Both are fixed by **dropping the number and completing the enumeration**, not by renumbering — the same correction that took the pinned count out of this file's header. The rules here cannot catch this: they check that a declaration still has a subject and that its reason is long enough. Nothing checks that prose is true, and this pair was untrue on the day it was written.

And a third place, caught in review: the file's **header** still said _"`role-guards.test.ts` is four guards on the grant path"_ — **two lines above** the paragraph that says no count of this map belongs in this comment. I had applied the rule to the size of the map and not to a count about an individual file written in the same breath. The same failure in the paragraph next to the lesson, at the smallest scale it can occur at.

The other two numbers in that header were checked and are **right**: `role-guards.test.ts` drives four verbs (`POST`, `PUT`, `PATCH`, `DELETE`) and `impersonation-denylist.test.ts` all five. Two of three survived, which is the honest version of the rule — a prose count is not always wrong, it is unverifiable by anything but a reader, so it has to be worth a reader's time.

## What the sabotage found

Each of the five broken on purpose, one at a time, restored from the index between experiments.

| the break                                       | what fired                                                   |
| ----------------------------------------------- | ------------------------------------------------------------ |
| `methods: []` on one entry                      | _states the methods it exercises_                            |
| a driven verb removed from a declaration        | _declares every method the file is SEEN to drive_            |
| `noEffect` deleted from `impersonation-session` | _every declared file that drives a write asserts its effect_ |
| `noEffect` added to a GET-only entry            | _no `noEffect` sits on a declaration that drives no write_   |
| `noEffect` cut to a few words                   | _every `noEffect` says why there is nothing to read back_    |

The third is the one worth reading: it is the whole MR in one experiment. Remove the exemption and the rule bites a real file; the exemption is load-bearing, not decorative.

The first fires **two** rules rather than one, correctly: a declaration emptied of its methods also stops declaring the `GET` that file visibly drives. Recorded rather than tidied away, because an experiment that fires more than it was aimed at is one whose extent was not asserted — which is the mistake the sibling MR made and had to redo.

## Verification

| command                                                               | result                                           |
| --------------------------------------------------------------------- | ------------------------------------------------ |
| `npm run typecheck`                                                   | green, four tsconfigs                            |
| `npx vitest run test/endpoint/{admin,auth,health,order,orders,roles}` | 165 files · **4172 passed · 138 skipped** (4310) |
| `npx vitest run test/endpoint/_meta/`                                 | 21 files · **165 passed** (165)                  |

`prettier --check` clean on everything touched. `_meta/` stood at 160 on this branch's base (!271); the five new rules are the difference. No benchmark — `perf` is the coordinator's, serially, after merge.

## Was stacked on !271, now on `main`

This branch was opened against `qa/1055-post-as-query` (#1066) because both halves touch `conventions.test.ts` and are the same finding from opposite sides. !271 merged while this was being written, so the branch is rebased onto `main` and the MR retargeted. `_meta/` re-run after the rebase: **165 passed**, unchanged.
