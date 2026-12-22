---
id: POST /admin/tax/zones
auth: admin
feature: "—"
test: test/endpoint/admin/tax.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "A zone is a set of match dimensions plus a priority. Creating one narrowed by country, region or postcode is proved in `admin-tax.test.ts`; the schema refusals are here."
---

# POST /admin/tax/zones — drawing a jurisdiction

- **Tier:** 3 · **Auth:** admin (`tax.create` ← `settings:manage`)
- **Test:** `test/endpoint/admin/tax.test.ts`


> A zone belongs to the instance (#97): creating one as an operator acting for a single organisation is a 403 `tax.zones_are_the_instances`, as on delete. Proved in `test/endpoint/admin/tax-reads-and-zone-delete.test.ts`.

## Priority is how two zones that both match are ranked

A destination can fall inside several zones — a country zone and a default zone at least — and
`priority` breaks the tie, with `zoneLevel` on the resolver reporting which won. S1 asserts the
priority persists, because a zone written without one silently ties with the default and the operator
sees the fallback's rate where they expected theirs.

The matching itself, and the country/region/postcode narrowing, are proved in
`test/integration/admin-tax.test.ts` under _creates a zone narrowed by country, region or postcode_.

| #   | Given / When                                              | Then                                         | Class              |
| --- | --------------------------------------------------------- | -------------------------------------------- | ------------------ |
| S1  | `{ key, name, countryCodes: ["DE"], priority: 10 }`       | 201; the codes and the priority both persist | happy + round-trip |
| S2  | no `key`; no `name`; a stray property                     | 400 each, naming the field; nothing written  | validation         |
| S3  | no cookie; an admin without `settings:manage`; a customer | 401, 403, 403 — and no row written           | unauth + forbidden |

**Not applicable:** `conflict`, `notfound`, `list`, `ownership`, `feature-gate`, `locale`, `pii`,
`ratelimit`.
