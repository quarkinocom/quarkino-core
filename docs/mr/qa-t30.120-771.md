# T30.120 — Membership plans: what is sold, and what it unlocks

Closes #771

Nine endpoints under `/admin/membership-plans`, none of which had a scenario document and none of which
had an endpoint test. Nothing under `src/` is changed.

## What this found

### 🔴 #1042 — four of the nine endpoints answer 500 on success, two of them after writing

`POST /`, `PATCH /{id}`, `GET /{id}` and `POST /categories` declare the **bare entity** as their
response schema while their controllers send an **envelope**. fast-json-stringify raises on the missing
required properties, Fastify turns it into a 500 — and the handler has already returned, so the write is
committed.

| request                                   | answer  | what actually happened   |
| ----------------------------------------- | ------- | ------------------------ |
| `POST /admin/membership-plans/categories` | **500** | the category was created |
| `POST /admin/membership-plans/`           | **500** | the plan was created     |
| `GET /admin/membership-plans/{id}`        | **500** | —                        |
| `PATCH /admin/membership-plans/{id}`      | **500** | the change was persisted |

The operator's version of this is the worst one: create a plan, be told something went wrong, try again,
get `409 A plan with that key already exists`. **It did not work, and also it did.** And because a
category is the first thing anyone creates here, the very first request ever sent to the membership
feature fails.

The _list_ endpoints declare their envelopes and work, which is the contrast that proves the diagnosis:
two schemas beside each other in one file, one right and one wrong. The repair is four lines, and each
line was run as its own experiment — see the sabotage table.

The same root cause, quieter: `DELETE /{id}` and `DELETE /categories/{id}` declare
`response: { 200: { type: "object" } }`, so the `{ deleted: true }` their services return reaches the
caller as `{}`.

### 🔴 #1043 — nothing serves the public plan list

`listPublicPlans` — the function that filters to `active: true, visibility: "PUBLIC"` **in the query**
so an unlisted plan is never carried into a response — has **no caller anywhere in `src/`**. AC6's
customer-facing half has no endpoint to point a scenario at, and the filtering that keeps an invite-only
plan off the shelf has never run outside a test. Same shape as #891.

### Why nothing caught either

`test/integration/membership-plans.test.ts` proves all eight acceptance criteria against the
**services**, in 300 lines containing no `app.inject`. So nothing had ever serialised one of these
responses.

`test/integration/permission-gate-reachability.test.ts` _does_ drive these routes, both directions, and
derives its corpus from this very route file. It asserts the passing side as **not 403**, deliberately,
because half its endpoints answer 404 for a record the fixture never created. **A 500 is not 403.**

🔴 That is the second critical defect this one weakening has hidden on the two route files it covers.
The first is **#1028** (T30.91, !244), where the same "not 403" assertion stepped over a _second_
capability gate that refuses every operator, because the fixture's `nope` id 404s before the gate is
reached. The property worth extracting for the lane contract:

> **A gate test whose passing side is asserted as "not 403" says nothing about whether the endpoint
> works.** On a route file with no other endpoint-level test it is the only thing standing between a
> broken surface and a green suite — and it will report green for a surface that refuses everybody and
> for one that crashes on every success alike.

## What ships

|                                                    |                               |
| -------------------------------------------------- | ----------------------------- |
| `test/endpoint/admin/membership-plans.test.ts`     | new, **78 tests**             |
| `docs/endpoints/scenarios/admin-membership-plans/` | 9 documents, **78 scenarios** |
| `src/`                                             | unchanged                     |

One to one: every scenario in the nine documents is a test in the file.

Because four endpoints cannot return a body, **every write scenario asserts the persisted plan, read
back through `GET /admin/membership-plans/`** — the one read on this surface that serialises. That is
the round-trip the contract asks for rather than a workaround for it, and it keeps holding after #1042
is repaired. The six broken responses are pinned once each, in their own tests, so that repairing the
issue reddens exactly those six and nothing else.

## Acceptance criteria

| AC                                                                      | State | Where                                                                                                                                                                                                                                      |
| ----------------------------------------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1 — each of TIME, QUOTA and BOTH expressible; forbidden columns refused | ✅    | four tests, each asserting **the columns the mode forbids as well as the ones it requires** — asserting only what a mode carries would pass against a row that carried everything                                                          |
| 2 — the same contradiction refused by the DATABASE                      | ↗     | not expressible from an endpoint: a route cannot write around itself. `test/integration/membership-plans.test.ts` drives the check constraint directly and is referenced rather than restated                                              |
| 3 — a whole number in a declared unit                                   | ✅    | one test, and it records **which layer refuses each half**: fractional and zero are 400s from the body schema, the missing unit is a 422 from the service. The service's own integer and positivity checks are unreachable from this route |
| 4 — an unknown entitlement refused, NAMING the key                      | ✅    | the message must contain both bad keys and **not** the good one; plus the closed loop — every key the picker offers is accepted by the create, and one it does not offer is refused                                                        |
| 5 — no price, currency or discount                                      | ✅    | `priceCents` in the body is a 400 `Unknown field.`, and the serialised list body contains none of those substrings at any depth                                                                                                            |
| 6 — invite-only absent from the public list, present for an operator    | ⚠️    | the operator half is asserted. **The public half has no endpoint — #1043**                                                                                                                                                                 |
| 7 — a category with plans on it cannot be deleted                       | ✅    | 409, and the category **and both plans** survive                                                                                                                                                                                           |
| 8 — another organisation's category is a 404, never a 403               | ✅    | four tests across create, patch, read and delete, each comparing the refusal **byte for byte** against an id that was never issued                                                                                                         |

### One more thing AC5 and the `forbidden` class have in common

The route gates `list`, `view`, `create`, `edit` and `destroy` separately, which reads as five powers an
owner could hand out separately. Expanding every capability in the vocabulary shows all five come from
`settings:manage` and nothing else, so **no actor can hold one without the rest** and a `forbidden`
scenario per action is not expressible. That is asserted rather than written in a comment, so the day a
`membership_plans:manage` capability is added the test fails and whoever added it learns that four
scenarios just became expressible. Related in shape to #989.

## The sabotage runs

28 experiments, each restored with `git checkout -- <path>`, each asserted to have applied at a unique
anchor. Every one reddened the scenario it was aimed at; the notable ones:

| Sabotage                                                                 | Red                                                       |
| ------------------------------------------------------------------------ | --------------------------------------------------------- |
| a term on a QUOTA plan is silently dropped                               | the AC1 scenario **alone**                                |
| an allowance with no unit is accepted                                    | the AC3 scenario and the PATCH TIME→BOTH scenario         |
| the unknown-entitlement refusal does not name the offenders              | three, led by the AC4 scenario — the 422 is unchanged     |
| entitlements stored in arrival order                                     | the de-duplication scenario and the picker/validator loop |
| a key is clash-checked before it is normalised                           | the two category-normalisation scenarios                  |
| the category delete counts plans **before** it asks whose category it is | the ordering scenario alone                               |
| the plan read fetches first and compares afterwards                      | the two byte-identity 404 scenarios                       |
| the plan list total counted over a different `where`                     | the tiling scenario and the empty page                    |
| **REPAIR #1042 (a)–(d)**, one endpoint per run                           | exactly its own pinned test, one each                     |

### Two things the sabotage found about the tests rather than the code

**A price added to the mapper alone leaves the leak assertion green.** The response schema declares a
closed set and fast-json-stringify serialises only from it, so an undeclared key never reaches the wire.
Fifth instance of the paired-guard shape in this programme. The assertion is not evidence that the
mapper is careful; it is evidence about the **pair** — and it does bite where it can: a price leaked
through a field the schema _does_ declare (`quotaUnit`) reddens it and two others, because it is written
over the serialised body rather than over a key list.

🔴 **A partial sabotage of a two-column rule reads exactly like an uncovered scenario.** Breaking only
the `quotaAmount` half of the PATCH's whole-row merge reddened nothing — the request was still refused,
for the `quotaUnit` half that was untouched, and the assertion "the refused fields contain
`quotaAmount`" passed on the wrong half. Nulling **both** allowance columns is the sabotage that
represents the defect, and it reddens that scenario alone. The first result would have been read as
"this test does not cover the merge"; it is the opposite.

## Fast check

```
npm run typecheck                     4 tsconfigs, exit 0
npx vitest run test/endpoint/admin    115 files · 3304 passed | 123 skipped (3427)
npx vitest run test/endpoint/_meta/    21 files · 146 passed (146)
```

`npm run gen:inventory` runs clean on this base and writes all nine rows complete — ☑ scen · ☑ tests ·
☑ green, with 11/15/7/11/7/6/8/7/6 scenarios. The generated artifacts are not committed; they are the
coordinator's to regenerate.

## Performance

`perf: pending` in every document. Benchmarking is serial and belongs to the coordinator.
