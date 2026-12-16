---
id: POST /admin/tax/classes
auth: admin
feature: "—"
test: test/endpoint/admin/tax.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "`kind` is a closed set of four. The one-default rule and the duplicate-key refusal are proved in `admin-tax.test.ts` and referenced, not repeated."
---

# POST /admin/tax/classes — naming a way to be taxed

- **Tier:** 3 · **Auth:** admin (`tax.create` ← `settings:manage`)
- **Test:** `test/endpoint/admin/tax.test.ts`

## Already covered next door

`test/integration/admin-tax.test.ts` proves the two rules that matter about a class: _creates a class
and keeps exactly one default_, and _refuses a duplicate key, a malformed key and clearing the last
default_. Both are single rules with real consequences and neither is re-asserted here.

The last of those is worth naming even though it is not re-tested: a shop with no default class has no
answer for a line that names none, so the refusal to clear the last default is the guard that keeps
`resolveTaxRate`'s fallback meaningful.

## What is left is the schema

`kind` is `STANDARD | REDUCED | ZERO | EXEMPT` and it is the only enum on the body. A class created
with an unknown kind would be a class the engine's own vocabulary cannot describe, so the refusal
belongs at the schema layer where it is a 400 rather than at write time.

| #   | Given / When                                              | Then                                        | Class              |
| --- | --------------------------------------------------------- | ------------------------------------------- | ------------------ |
| S1  | `{ key, name, kind: "REDUCED", sortOrder }`               | 201; the row persists with its key and kind | happy + round-trip |
| S2  | no `key`; no `name`; `kind: "NOPE"`; a stray property     | 400 each, naming the field; nothing written | validation         |
| S3  | no cookie; an admin without `settings:manage`; a customer | 401, 403, 403 — and no row written          | unauth + forbidden |

**Not applicable:** `conflict` (the duplicate-key refusal is proved in `admin-tax.test.ts`),
`notfound`, `list`, `ownership`, `feature-gate`, `locale`, `pii`, `ratelimit`.
