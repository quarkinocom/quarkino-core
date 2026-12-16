---
id: POST /admin/tax/rates
auth: admin
feature: "—"
test: test/endpoint/admin/tax.test.ts
dependsOn: [POST /admin/tax/classes, POST /admin/tax/zones]
settings: []
i18n: error messages only
notes: "The overlapping-window refusal, the closed-successor acceptance, the inactive-rate exception and the inverted window are all proved in `admin-tax.test.ts` (AC1). Referenced, not repeated."
---

# POST /admin/tax/rates — a percentage, with a window

- **Tier:** 3 · **Auth:** admin (`tax.create` ← `settings:manage`)
- **Test:** `test/endpoint/admin/tax.test.ts`

## Acceptance criterion 1 is already proved next door

`test/integration/admin-tax.test.ts` carries the whole of it, and it is a good suite:

- _refuses an overlapping window and names the rate it clashes with_ — the write-time half of AC1;
- _accepts a successor once the previous rate is closed_ — the same rule from the other side, which is
  what stops the refusal being a blanket one;
- _lets an inactive rate overlap — it cannot be resolved anyway_, the exception with its reason;
- _rejects an inverted window and a bad component list_;
- and, under `effective dating`, _applies the rate in force at a moment, not today's_ and _ignores a
  staged future rate until its date arrives_ — the resolution half of AC1.

None of that is repeated here. Two tests of one rule disagree the day the rule changes, and this
particular set is the kind a lane should be glad to find rather than duplicate.

## What is left is the schema and the two references

`components` has `minItems: 1`. A rate with no components charges nothing while looking configured,
which is the fail-open shape this programme keeps meeting, and here the schema closes it — S2 asserts
it as a named 400 rather than trusting that nobody would send one.

`taxClassKey` and `taxZoneKey` are resolved at write time and a missing one is a 404, not a silent
insert. That was the contrast worth drawing with `POST /admin/shipping/methods`, which accepted three
unchecked references of the same kind — the same programme, the same sort of column, opposite
answers. **This endpoint was the precedent #904 followed**: the shipping method's `taxClassKey` is
resolved at write time now too (a 422 there rather than a 404, because the key is one field of a
larger body). `formId` and `mediaAssetId` beside it still are not — #911.

| #   | Given / When                                                    | Then                                                | Class              |
| --- | --------------------------------------------------------------- | --------------------------------------------------- | ------------------ |
| S1  | a class, a zone, one component and an open-ended window         | 201; the components persist and `validTo` is null   | happy + round-trip |
| S2  | no `taxClassKey`; no `name`; `components: []`; a stray property | 400 each, naming the field; nothing written         | validation         |
| S3  | 🔴 a `taxClassKey` no class has                                 | 404 — the reference is resolved, not stored blindly | notfound           |
| S4  | no cookie; an admin without `settings:manage`; a customer       | 401, 403, 403 — and no row written                  | unauth + forbidden |

**Not applicable:** `conflict` (the overlapping-window refusal is proved in `admin-tax.test.ts`),
`list`, `ownership`, `feature-gate`, `locale`, `pii`, `ratelimit`.
