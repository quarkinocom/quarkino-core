---
id: PATCH /admin/tax/classes/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/tax.test.ts
dependsOn: [POST /admin/tax/classes]
settings: []
i18n: error messages only
notes: "A partial update: a field not mentioned survives. 404 for an unknown id, but 400 first when the body is schema-invalid — Fastify judges the body before the handler looks the id up."
---

# PATCH /admin/tax/classes/{id} — renaming a class without retargeting it

- **Tier:** 3 · **Auth:** admin (`tax.edit` ← `settings:manage`)
- **Test:** `test/endpoint/admin/tax.test.ts`

## A patch, not a replace

Unlike the workflow endpoints in T30.50, this one leaves unmentioned fields alone. S1 asserts that a
rename preserves both the key and the kind, because a class's `key` is what every rate and every
product line references — a patch that reset it would orphan the lot silently.

## 404 before the body, except when the schema speaks first

`updateTaxClassForAdmin` loads the row before doing anything of its own, so a well-formed body against
a missing id is 404. But Fastify validates the body **before** the handler runs, so a schema-invalid
body against a missing id is 400 — the id is never looked up. S2 asserts both directions in one
scenario, because "404 wins" is the natural assumption and is only true of the service's own checks.

| #   | Given / When                                              | Then                                            | Class                 |
| --- | --------------------------------------------------------- | ----------------------------------------------- | --------------------- |
| S1  | `{ name: "Renamed" }` on a class with a key and a kind    | 200; the name changes, the key and kind survive | happy + round-trip    |
| S2  | an unknown id with a valid body; then with `kind: "NOPE"` | 404; then **400** — the body is judged first    | notfound + validation |
| S3  | no cookie; an admin without `settings:manage`; a customer | 401, 403, 403 — and the class unchanged         | unauth + forbidden    |

**Not applicable:** `conflict`, `list`, `ownership`, `feature-gate`, `locale`, `pii`, `ratelimit`.
