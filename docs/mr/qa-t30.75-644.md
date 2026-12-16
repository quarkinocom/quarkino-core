# T30.75 — A record's timeline

Closes #644

Two endpoints — `GET /admin/timeline/{targetType}/{targetId}` and
`POST /admin/timeline/nodes/{nodeId}/confirm` — neither of which had a scenario document.
20 scenarios, 16 passing and 4 skipped against four defects filed from this bundle.

## What this found

**Four defects, three of them in the authorisation of a single 40-line registry.** The
headline is that the criterion this bundle exists to verify — AC 5, _"confirming is gated on
the target's confirm PERMISSION rather than its read capability"_ — **cannot be witnessed**
on the targets that matter, and one target cannot be confirmed by anybody at all.

| issue | what                                                                                   | priority |
| ----- | -------------------------------------------------------------------------------------- | -------- |
| #1047 | Nobody can confirm an `entry` node: `confirmPermission` names an undeclared permission | high     |
| #1048 | The confirm gate has an empty refusal set on `order` and `case` — read implies confirm | high     |
| #1049 | A system-written node is served as a deleted human account; `actorKind` never ships    | medium   |
| #1050 | Confirm resolves the node before checking rights, while the read endpoint gates first  | low      |

### #1047 — a gate that refuses everyone, including `super_admin`

`TIMELINE_TARGETS.entry` declares `confirmPermission: "content_types.publish"`.
`isDeclaredPermission("content_types.publish")` is **false** — it is not in the catalog, and
no capability grants it. The only `.publish` the alias layer produces anywhere is
`content.*.publish`; `permissionGranted` matches segment by segment, so a three-segment grant
cannot cover a two-segment want.

`entry.review.approved` is declared `confirmable: true`, so this is a dead feature rather
than a latent typo. Measured end to end:

```
READ  super_admin      -> 200  [{"label":"Review approved","confirmable":true}]
CONFIRM super_admin    -> 403
CONFIRM content:manage -> 403
```

The read shape tells the client the node is confirmable. Nobody in the system can confirm it.

**The root cause is that nothing checks.** `confirmPermission` is typed `string`.
`assertDeclaredPermissions` exists for precisely this failure — its docblock says _"a typo is
a boot error with an address rather than a 403 nobody can explain"_ — and is called only over
the permissions the **routes** declare, so the registry sits outside its reach. Three
declarations, one wrong, zero guards. The guard is written here as a skipped scenario.

### #1048 — the separation the registry declares does not exist

The registry separates reading from attesting and says the split is deliberate: _"confirming
is a claim of responsibility, not a side effect of being able to look."_ Measured over all 42
capabilities:

| target | read capability  | confirm permission      | read implies confirm? | anything else grants it |
| ------ | ---------------- | ----------------------- | --------------------- | ----------------------- |
| order  | `orders:manage`  | `orders.process`        | **yes**               | no                      |
| case   | `cases:manage`   | `cases.process`         | **yes**               | no                      |
| entry  | `content:manage` | `content_types.publish` | no                    | no — #1047              |

The read gate is `hasCapability(…, "orders:manage")`, literal set membership, and
`orders:manage` expands to include `orders.process`. So the confirm check can only refuse a
caller `assertMayRead` refused eleven lines earlier. **The set of actors AC 5's scenario needs
is empty.**

The repository already contains the fix idiom: `MANAGE_NOT_PROCESS`, written for "a resource's
`process` action [as] the supervisor's half of a two-person control", used at exactly one site
— `stocktake:manage` holds view/create/edit and `stocktake_review:manage` holds `process`.
Orders and cases have no counterpart.

No privilege escalation: the population that can confirm is exactly the population that could
already read. The cost is that a declared two-person control is not one.

**What the existing test is not.** `timeline.test.ts:271`, _"refuses a caller without the
target's rights"_, reads like AC 5's assertion. Its actor holds `content:manage` and no order
rights at all, so it is refused by the **read** gate — it proves _no rights → refused_, which
is true and not the criterion.

### #1049 — the sentinel survives the write and not the read

AC 3 asks that a node written with no request in scope carry the system sentinel. It does, in
the database. `TimelineNodeDTO` and `timelineResponseSchema` have no `actorKind`, so it never
leaves the server, and `system` has no `User` row — hydration falls to `tombstone()`:

```json
"actor": { "id": "system", "displayName": "Deleted account", "avatarUrl": null, "deleted": true }
```

`deleted` is the flag clients are documented to localise their wording from, so every
automated step renders as an erased operator. The change history — which these routes describe
as using _"the same addressing, for the same reason"_ — does expose `actorKind`, with a
comment saying it is what a client renders from. The existing assertion reads the row through
Prisma, which is why the API-level gap was invisible.

## Scenarios

`docs/endpoints/scenarios/admin-timeline/` — 9 for the read, 7 for the confirm.
`test/endpoint/admin/timeline-endpoints.test.ts` — 16 passing, 4 skipped.

The four skipped scenarios each name their issue and none could be made green without
changing product behaviour: #1048's needs an actor the capability model cannot mint, #1047's
two need a permission that does not exist, and #1049's needs a field that is not in the
response schema.

`timeline.test.ts` (M37 T37.2) is referenced, not duplicated: it owns the declared vocabulary,
the adapter, the merge order, both 409s and the read gate.

## Sabotage — every 🔴 scenario proved able to fail

Each patch was applied at an anchor asserted unique first, and restored with
`git checkout -- <path>`.

| scenario                                 | sabotage                                        | result                                                      |
| ---------------------------------------- | ----------------------------------------------- | ----------------------------------------------------------- |
| refuses on rights before it looks        | swap `assertMayRead` / `assertTargetVisible`    | **fails** — `expected 403 but got 404`                      |
| resolves a label in the requested locale | pin the label call to `"en"`                    | **fails** — `expected ['Packed'] to equal ['بسته‌بندی شد']` |
| exposes exactly four actor fields        | the mapper emits `email: user.email`            | **passes** — the mapper is NOT the guard                    |
| exposes exactly four actor fields        | …and `actorSchema` allows additional properties | **fails** — the schema's strip IS the guard                 |
| reports the attestation on the next read | drop `confirmedBy` hydration                    | **fails** here, `timeline.test.ts` **passes** (15/15)       |

Two of these are worth more than the pass/fail.

**The PII guard is not where it looks.** A reviewer reading the mapper would conclude the
response is guarded by code that does not guard it; `actorSchema`'s `additionalProperties:
false` is what strips a leak, and a schema loosened for an unrelated reason would open it
silently. Recorded in the scenario document.

**The round-trip sabotage discriminates between the two suites.** A confirmation that
persisted correctly and never surfaced was green everywhere before this scenario existed —
measured, not asserted: `timeline.test.ts` reports 15/15 with the read hydration removed.

## The four skips are non-vacuous, each measured before being skipped

A scenario skipped against a defect is only worth committing if it would **fail** when
unskipped. A skip that would pass anyway records nothing and unskips into a false
confirmation the day someone tries. Each was established by direct measurement, not by
reading the code:

| scenario                | asserts                                 | measured today                                               | would fail if unskipped |
| ----------------------- | --------------------------------------- | ------------------------------------------------------------ | ----------------------- |
| AC 5 refusal (#1048)    | `orders:manage` confirming → 403        | it returns **200**                                           | yes                     |
| entry review (#1047)    | `super_admin` confirming an entry → 200 | it returns **403**                                           | yes                     |
| registry guard (#1047)  | every `confirmPermission` is declared   | `isDeclaredPermission("content_types.publish")` is **false** | yes                     |
| system sentinel (#1049) | `actorKind: "SYSTEM"`, `deleted: false` | no `actorKind` in the body; `deleted` is **true**            | yes                     |

So each unskips into a red test the day its issue is fixed, which is the only state in which
a skip is doing work.

## A separate finding: `main` fails `gen:inventory:check`

Reported to the coordinator; recorded here because it is not mine to fix and will recur.

On a tree byte-identical to `origin/main` with none of this branch's work present,
`npm run gen:inventory:check` exits 1. Measured first on `c3618c5d` — 33 rows rewritten, 31
of them belonging to other lanes — and again after rebasing onto `fe1f5af2`, where the
regeneration in this branch rewrites **34 rows, 32 of them foreign**:

| area                        | rows | whose           |
| --------------------------- | ---- | --------------- |
| `/admin/collections/*`      | 9    | T30.180         |
| `/admin/membership-plans/*` | 9    | T30.120         |
| `/admin/orders/drafts/*`    | 9    | order-desk lane |
| `/admin/history/*`          | 3    | T30.74 (!246)   |
| `/admin/retention/*`        | 2    | T30.78 (#647)   |
| `/admin/timeline/*`         | 2    | **this bundle** |

It matters more than the row count because `gen:inventory:check → gen:bundles:check →
gen:collection:check` are `chained: true` in `scripts/gate/definition.ts:36`, so step 1's
failure means the two downstream checks **never run**. One stale artifact does not redden one
step; it removes two checks from the gate and leaves them looking unreached rather than
unrun.

The mechanism is structural rather than anyone's mistake. Each lane regenerates against a tree
holding only its own scenario documents, so its committed file has its own rows filled and
every other lane's stale. Git merges the text without conflict and the union of rows looks
right, but the merged file is not what the generator produces from the merged sources. **No
branch is wrong — the merge result is**, and a diff cannot show it because both sides are
textually plausible. The only instrument that detects it is running the generator on the
merged tree, which is exactly the check the chain skips when it fails.

This branch demonstrates the same hazard in miniature and how to resolve it. Rebasing onto
`fe1f5af2` conflicted on `INVENTORY.md`, because !250 had landed a **partial** regeneration
covering its own four rows. Resolving a generated artifact by merging text would have produced
a file no generator would emit; the resolution was to discard both sides — take the new base's
copy, re-run the generator on the rebased tree — and the graph files, which merged _cleanly_
from the old base and were therefore silently wrong, had to be regenerated for the same reason.
A clean merge is not evidence about a generated file.

The regeneration is committed here **in its own commit**, separate from the bundle, so it can
be dropped or kept independently. Hand-editing a generated file down to two rows would have
left main red and put an authored line in a generated artifact — a line the next regeneration
silently deletes.

## Verified

On the rebased tree (`fe1f5af2`), as printed:

```
typecheck exit:0                                   (four tsconfigs; the test one is the strict one)
prettier --check, this branch's files   exit:0
gen:inventory:check                     exit:0     Endpoint artifacts are up to date (749 endpoints)

admin area    Test Files  122 passed (122)
              Tests  3533 passed | 128 skipped (3661)        exit:0

_meta         Test Files  21 passed (21)
              Tests  146 passed (146)                        exit:0
```

This file on its own: 16 passed, 4 skipped, 20 total.

`npm run gate` was not run — the round splits it to the coordinator, who runs it once per
merged batch against `main`, which is the only place it says anything about the combination.
`perf: pending`; not benchmarked, because concurrent `autocannon` runs measure each other.

**Repository-wide `prettier --check` still fails on five files** belonging to T30.78 (#647).
They are untouched by this branch — `git diff --name-only origin/main...HEAD` does not list
them — so their content here _is_ origin/main's content and they fail there by construction.
Not carried in this MR: they are not this bundle's work and nothing in it requires them.

## Issues filed — for the coordinator's hand-close, not closed here

#1047, #1048, #1049, #1050. None appears in a `Closes` line: they are open defects this
bundle found, not things it fixes. Only `Closes #644` is claimed.
