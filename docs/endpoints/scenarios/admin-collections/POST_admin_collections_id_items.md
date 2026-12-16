---
id: POST /admin/collections/{id}/items
auth: admin
feature: "—"
test: test/endpoint/admin/collection-membership.test.ts
dependsOn:
  - GET /admin/collections/{id}/items
settings: []
i18n: n/a
notes: "Appends one member at MAX(position) + 1. Three member types, three DIFFERENT tenancy rules and ONE liveness rule since #1041 — the predicate the public read pages by. An unknown or dead member is a 422 naming `memberId`, not a 404: the value is in the body."
---

# POST /admin/collections/{id}/items — scenarios

- **Auth:** admin · **Permission:** `collections.edit`, reached by `content:manage` · **Tier:** `authenticated-write`, keyed by actor

## One insert, not a rewrite

Appending reads `MAX(position)` and inserts one row, so a rail of a thousand things is not rewritten
because somebody added a thousand-and-first. The position collision is retried (three attempts) and
**only** the position collision: a duplicate member is the editor's mistake and must reach them as
one (#553 AC 9), so it is rethrown for the service to translate. Distinguishing the two unique
violations is `isPositionCollision`, and it refuses to guess — a collision whose index it cannot
read is _not_ treated as the retryable one.

## The member type is explicit, and that is a schema decision

`{ memberType, memberId }` rather than three optional id fields. Three would let a caller send two,
and the request would then have to be refused for a shape the check constraint already forbids one
layer down. One `memberType` cannot be ambiguous.

## 🔒 Absent and forbidden are the same sentence

An entry in another organisation is refused **exactly** as a made-up id is, message included. Both
paths land in `resolveMember` and both throw `collection.member_not_found`. Anything else is a
probe: one id at a time, an operator learns what a competitor tenant has published.

`Term` and `User` are declared `global_()` in `scoped-tables.ts` on purpose — a term is "a term in a
shared taxonomy", a user is "a person, not a tenant's record" — so there is no organisation for
either to cross. AC 5 bites on **one** of the three types, and the other two are a stated decision
rather than a check somebody forgot.

## ✅ Three member types, ONE liveness rule — #1041, fixed in wave 8

That decision is written down. The **liveness** one was not, and it differed per type:

| member | was                                           | is                                               |
| ------ | --------------------------------------------- | ------------------------------------------------ |
| entry  | soft-deleted refused; a TEMPLATE refused      | unchanged                                        |
| term   | a term in an **inactive taxonomy** accepted   | **refused** — the term's flag AND its taxonomy's |
| user   | a soft-deleted, scrubbed account **accepted** | **refused**                                      |

The entry path refuses a template with an argument the service states in full: _"the row cannot
render" is a different claim from "the row cannot be added", and only the second survives a future
rail that renders drafts for a preview._ That argument applies to a deleted user with more force,
because of what the row **is**: `CollectionItem` is declared `holds: "personal"` with
`erase: "delete"` and is exported to the data subject as `curatedPlacements`. And `User` is
`erase: "scrub"` — the account row **survives erasure as a tombstone**, deliberately, so
`findUserById` keeps returning it. An operator could therefore create a fresh personal-data row about
a person whose erasure had already run, and the erasure will not run again.

**The rule is the READ's.** `resolveMember` now asks the liveness half of `visibleMembersFrom`: an
entry that is not soft-deleted, a term whose own flag and whose taxonomy's flag are both set, a user
with no `deletedAt`. Curating a member the storefront is guaranteed never to render is not a feature,
and borrowing the predicate is what stops the write and the storefront drifting apart.

🔴 **Only the liveness half.** The read also wants an entry PUBLISHED and a profile public and
approved, and those are states that come **back** — refusing to curate a draft would break the
ordinary editorial case of building a rail before publishing its contents. Liveness is the half that
does not come back. The `visible` badge still reports the rest.

**And the case the issue is actually about — an account erased _afterwards_ — is the erasure's.**
Measured rather than assumed: `CollectionItem` is `erase: "delete"`, so the placement is removed
outright and there is nothing left to filter. `u."deleted_at" IS NULL` in the read is the second
line, for a tombstone a future disposition change would leave behind.

## ✅ 422, not 404 — the member is NAMED, the rail is ADDRESSED

`memberId` is a field in the request body, so §1 of `docs/api-contract-standards.md` puts it on the
**named** side: `422 VALIDATION_FAILED` with `details.fields.memberId`, which a panel can draw
against the box the operator typed into. It answered 404 — the same status the collection id in the
**path** correctly gets — so a client had no way to tell "no such rail" from "no such member".

🔒 The anti-probe property above is untouched, because it is about every reason giving the **same**
answer rather than about which answer: a made-up id, a foreign-organisation entry and an erased
account are still byte-identical, and a scenario asserts exactly that.

## Scenarios

| #   | Given / When                                        | Then                                                                                                                                   | Class                |
| --- | --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| 1   | An entry, a term and a user added in turn           | 201 each, each through its own typed column, positions `0,1,2`                                                                         | happy · round-trip   |
| 2   | A second add to a rail that already has members     | appended at the end; **every existing row is byte-identical, position included**                                                       | round-trip           |
| 3   | The same member twice                               | 409 naming its **type**, and exactly one row remains — asserted once per member type, because the constraint is three separate indexes | conflict             |
| 4   | The same member in a **different** collection       | 201 — the index is per collection                                                                                                      | conflict             |
| 5   | `memberType: "widget"`                              | 400 `REQUEST_VALIDATION`, `details.fields` naming `memberType`                                                                         | validation           |
| 6   | No `memberId`; an undeclared `position`             | 400, naming the field / refusing the property                                                                                          | validation           |
| 7   | A made-up member id                                 | ✅ 422 naming `memberId` and the **type**, not a raw foreign-key error                                                                 | validation           |
| 8   | 🔒 An entry of **another organisation**             | ✅ 422 — same status, same message as scenario 7, proved with a two-organisation fixture                                               | ownership            |
| 9   | 🔒 A term and a user, from "another organisation"   | both resolve — they are instance-scoped, so there is no organisation to cross                                                          | ownership            |
| 10  | ✅ A dead member of **every** type, in one test     | 422 each, `details.fields.memberId`, nothing written — entry, user, retired taxonomy, inactive term (#1041)                            | forbidden            |
| 11  | ✅ A LIVE member of every type                      | 201 each — a draft entry and an unapproved profile stay curatable, and merely invisible                                                | happy                |
| 12  | 🔒 An erased account and a made-up id               | identical status, key and message — the refusal is not an oracle for who existed                                                       | pii                  |
| 12b | 🔒 A member erased **after** being curated          | the placement is **deleted** by the erasure (`erase: "delete"`), so no surface shows it — exercised through `deleteUserForAdmin`       | pii                  |
| 13  | An unpublished entry vs a published one             | `visible: false` / `visible: true` on the 201 itself                                                                                   | happy                |
| 14  | A duplicate with `Accept-Language: fa`              | the Persian refusal, `Content-Language: fa`, still naming the member type                                                              | locale               |
| 15  | A made-up collection id, and another organisation's | 404 about the rail, before the member is even looked at                                                                                | notfound · ownership |
| 16  | No credentials / a garbage token                    | 401                                                                                                                                    | unauth               |
| 17  | An operator without `content:manage`                | 403, and no row is created                                                                                                             | forbidden            |
| 18  | A rail holding a user                               | the 201 names `memberId` and nothing about the person                                                                                  | pii                  |

**Not applicable:** `list`, `feature-gate`, `ratelimit` (one assertion for the area's write tier,
in the reorder document).

## Scenario 2 is the one that catches an accidental rewrite

"Appends at the end" can be satisfied by an implementation that rewrites every position and happens
to put the new one last. The assertion is that the existing rows are **unchanged**, `position`
included — because the rewrite is invisible in the response, costs more with every member, and is
the thing that turns a rail of a thousand into a lock contention problem.
