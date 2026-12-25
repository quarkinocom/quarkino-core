---
id: POST /admin/divisions/
auth: admin
feature: "—"
test: test/endpoint/admin/divisions.test.ts
dependsOn:
  - POST /admin/auth/login
settings: []
i18n: the base name is the operator's; other locales go through the translations route
notes: "The only mechanism by which the tree gains a city — the seed stops at PROVINCE. `path`, `depth` and `sortOrder` are derived and appear in no body. A sibling name collision is a 409, not the 500 it was."
---

# POST /admin/divisions/ — scenarios

- **Auth:** admin · **Permission:** `divisions.create` (expanded from `settings:manage`)
- **Test:** `test/endpoint/admin/divisions.test.ts`

## This is not the administrative convenience it looks like

The seed stops at `PROVINCE`, so this endpoint is the **only** way a gazetteer ever gains a city.
A bundle that creates a province and stops has not touched the reason the task exists — hence the
three shapes that matter: a city under a province, a neighbourhood under a city, and a city
**directly under a country**, which is what the several countries with no province tier need.

## 🔴 `path` and `depth` are the system's, and the schema is what says so

They appear in no request body. With `additionalProperties: false` that is not a convention a reviewer
has to notice: a body carrying `path` is a 400 before any handler runs. An endpoint that accepted one
would let a caller name ancestors the row does not have, and every subtree read downstream would
believe it. Opening the create schema reddens exactly the scenario that sends them.

`sortOrder` is absent for the same reason — ordering is set per sibling set by the reorder endpoint, and
a create that took one would let one caller renumber a set another was reading.

🔴 **That was only half of it, and the half that was missing is the one that showed.** Leaving the
property out of the body stops a caller supplying a position; it does not produce one. `createDivision`
wrote nothing, the column defaulted to `0`, and every division under one parent tied — so the list's
first sort key never did anything and the order a reader saw was the name tiebreak behind it. The
create appends now: `max(sortOrder) + 1` over the parent scope, under an advisory lock, in the
transaction that creates (#936 census, where this surface was found by counting rather than reported —
the same way it became the sixth reorder surface in #975).

🔴 **A node's own id is not in its own path.** `path` holds the ancestors, so its last segment is the
**parent's** id and a root's path is `/`. Reading it the other way round is the easy mistake and the one
under which a root's path would look like `/{id}/`; the round-trip scenario asserts the parent's id
explicitly for that reason.

| #   | Given / When                                                                               | Then                                                                                                                                                                           | Class              |
| --- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------ |
| S1  | no `name` · no `level` · `level: "TOWNSHIP"` · `latitude: 91` · a 13-character `isoCode`   | 400 each, naming the field                                                                                                                                                     | validation         |
| S2  | a city under a country, with coordinates and an ISO code                                   | 201; the row carries all of it, `path` ends with the **parent's** id, `depth` 2                                                                                                | happy · round-trip |
| S3  | a body carrying `path`, then one carrying `depth`                                          | 400 — refused, not quietly ignored                                                                                                                                             | validation         |
| S4  | a city under a province, a neighbourhood under a city, a city **directly** under a country | 201 each; the three shapes the seed cannot produce                                                                                                                             | happy              |
| S5  | a child at the same level as its parent, then shallower                                    | 400 naming **both** levels                                                                                                                                                     | validation         |
| S6  | a parent id nothing answers to                                                             | 400 saying it was the PARENT that was not found                                                                                                                                | validation         |
| S7  | a `COUNTRY` with no country code; a `CITY` carrying one                                    | 400 each — the code belongs to exactly one tier                                                                                                                                | validation         |
| S8  | a super-admin; then an admin without `settings:manage`                                     | every write reaches the first and none reaches the second — **both** directions, because the first half passes on its own when a resource is unreachable                       | forbidden          |
| S9  | the other writer of the table, read as source                                              | the seed's writer is typed to three levels and names none of the deeper three, so this endpoint really is the only way a CITY arrives — and a city created here still succeeds | happy              |
| S2b | a second place with one name, one level and one parent                                     | 409 `geo.sibling_name_taken` naming the place; exactly one row survives (#977's census — it was a 500)                                                                         | conflict           |
| S2c | the same name under a **different** parent                                                 | 201 — the index is scoped to the parent, and refusing this would be the guard inventing a rule                                                                                 | conflict           |

Rows S3–S8 are proved by the blocks this file already carried from M54 T54.4 and are referenced rather
than rewritten; S1, S2 and S9 are this bundle's.

## The uniqueness claim was checked rather than trusted (S9)

A premise about a **write surface** is not settled by reading the route list. Two things write
`divisions`: this admin service, and the install's `reference.divisions` reference data
(`src/services/reference/reference-data.ts`, the seed's `divisions.ts` until M71). The install's
row builder is typed `"CONTINENT" | "COUNTRY" | "PROVINCE"`, which is what makes the claim true
rather than merely stated.

S9 asserts that structurally, with comments stripped first because that file argues about its levels
in prose. Widening the union — a one-line change nothing else would notice — turns it red.

## 🔴 `conflict` was marked not-applicable, and the schema says otherwise

This document used to say the class did not apply, because "two places may legitimately share a name
— that is what the search's ancestor path exists for". Half true, and the half that is wrong is the
half with an index behind it: `@@unique([parentId, level, name])`. Two cities called Springfield are
fine; **two cities called Springfield in one province** are not, and the database has always said so.

Nothing translated that constraint, so the refusal reached the caller as a raw Prisma error — a
**500** on both the create and the rename, found by #977's census rather than by anybody hitting it.
It is now a 409 `geo.sibling_name_taken` naming the level and the name, because "that name is taken"
is not actionable without saying taken _where_, and the tree is the whole point of this resource.
S2c is the control: the same name under a different parent is still a 201, which is what the scoped
index is for.

**Not applicable.** `notfound` (the missing-parent case is a 400 naming the parent, asserted above),
`list`, `feature-gate`, `locale` (the base name is the operator's own text; other locales are the
translations route), `ratelimit` (the global admin tier; no per-route limit is declared).

## In the reader's language (#221)

`geo.level_not_deeper` and `geo.sibling_name_taken` name the levels in the reader's words (`geo.level.*`: «شهر», "city"), not as the code spells them. `messageParams` keeps the levels' codes; `messageTerms` names their keys (`test/unit/division-validation.test.ts`, `test/integration/error-message-key.test.ts`).
