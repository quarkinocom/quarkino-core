## Summary

The seed did not finish on a fresh instance, and a product carrying a reference code could not be
translated at all. Both were the same defect, and it was a contradiction between two milestones
rather than a bug in either.

`reference` had a plain unique index on `entries((data->>'reference'))`, scoped by **neither locale
nor translation group**. A product's Persian row is the _same product_ and therefore the same code,
so it collided with its own English row. The index was added with reservations (M6-era), before
translations existed (M28), and nothing reconciled them afterwards.

Nothing caught it because no test ever translated an entry that carried a `reference`.

## Reproduced first, both halves

```
✓ a sister row in another locale collides on data->>'reference'      ← the defect
✓ two DIFFERENT products sharing a reference are still refused        ← the guarantee to keep
```

The second matters as much as the first: it is what any fix has to preserve.

## Why the issue's own first option is not implementable

"Scope the index to the canonical locale" cannot be written. A Postgres index predicate must be
`IMMUTABLE`, and the default locale here is a runtime setting (`i18n_default_locale`) that each
white-label instance chooses for itself. Freezing `'en'` into a migration contradicts the product.

## What was built

A content field may now declare two things in its `config`:

| Flag     | Meaning                                                                                  |
| -------- | ---------------------------------------------------------------------------------------- |
| `shared` | one value for the whole translation group — it belongs to the thing, not to the language |
| `unique` | no two _distinct_ things carry that value                                                |

Uniqueness lives in `EntryFieldClaim`, whose primary key states the rule exactly:

```prisma
@@id([fieldKey, value])   // one translation group may claim a given (field, value)
```

Every sister shares the group, so a translation is free. Two different products asking for one code
is a **primary-key violation raised by Postgres**, not a check a race could slip past — the property
the old index had, and which had to survive.

Keyed by `fieldKey` rather than hardcoding `reference`, so any field declared `shared + unique` uses
it. That is the generic mechanism **M35** builds on, pulled forward because the owner chose to build
the model rather than patch the symptom.

## Two engineering decisions worth reviewing

**1. The value stays mirrored into each sister's `data` rather than living in one place.**

`checkout.service.ts:376` reads `p.data.reference` to stamp the code onto an order line, and every
catalogue read does the same. Normalising the storage would have meant rewriting the money path to
satisfy normal form — a bad trade. Instead the engine writes the value to every sister on save, so
the languages cannot disagree: editing the code on the Persian row changes it for the product,
because there is no such thing as the Persian code.

**2. One honest cost.**

The guarantee is no longer enforced against a raw `prisma.entry.create` that bypasses the service.
`reservation-repo.test.ts` asserted exactly that; it now asserts the guarantee where it actually
lives. The seed writes entries directly, so it reconciles its claims at the end — the same
derivation the migration performs for an existing database.

## Migration

`20260822120000_entry_field_claims` creates the table, backfills claims from existing entries
(`DISTINCT ON`, oldest entry wins where a restored database somehow holds a duplicate), and drops the
index that was wrong.

## A test-isolation hole found on the way

`resetDatabase()` truncates a hand-written list of ninety-odd tables and relies on `CASCADE` for the
rest. `entry_field_claims` deliberately has no foreign key to `entries` — a claim belongs to a group,
not a row — so **neither reached it** and its rows leaked between tests.

The first check written for this was the wrong one: verifying the _list_ fails, because most tables
are cleared transitively and never appear in it. `reset-leaves-no-rows.test.ts` asserts the property
that matters instead — after a reset every table is empty, with the table list read from Postgres
rather than maintained by hand. Verified against a deliberate leak.

## Verification

- The seed now **completes on a fresh database**: 49 entries, 19 Persian sisters, 3 claims, zero
  errors — where it previously died at `i18n.ts:128`.
- Eight new tests covering translation, blank-mode inheritance, the preserved guarantee, mirroring
  from either side, code release and re-use, a failed save not freeing a live code, and a field that
  is _not_ shared being untouched by any of it.
- `npm run typecheck` · `npm run lint` · `npm run format:check` — clean
- **352 test files / 2594 tests passing** (from 350 / 2586)
