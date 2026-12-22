---
id: PATCH /admin/tax/zones/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/tax.test.ts
dependsOn: [POST /admin/tax/zones]
settings: []
i18n: error messages only
notes: "Editing the match dimensions of a zone changes which destinations resolve to it, and therefore what future orders are charged — placed orders keep their snapshot."
---

# PATCH /admin/tax/zones/{id} — moving a border

- **Tier:** 3 · **Auth:** admin (`tax.edit` ← `settings:manage`)
- **Test:** `test/endpoint/admin/tax.test.ts`


> A zone belongs to the instance (#97): changing one as an operator acting for a single organisation is a 403 `tax.zones_are_the_instances`, as on delete. Proved in `test/endpoint/admin/tax-reads-and-zone-delete.test.ts`.

## Widening a zone is a pricing change with no other announcement

Adding a country code to a zone silently re-prices every future order to that destination, because the
zone is what `resolveTaxRate` matches on. There is no confirmation step and no diff shown — the same
shape as the shipping-zone edits in T30.41, and the same reason it is worth asserting the array lands
exactly as sent rather than merged or appended.

S1 asserts the replacement and that an unmentioned field survives, in one scenario: an operator adding
`AT` to a German zone must not discover the zone has also been renamed to its default.

Placed orders are unaffected, for the same structural reason as
`PATCH /admin/tax/rates/{id}` — an order's `taxBreakdown` is a frozen column with no relation to a
zone. Asserted there rather than duplicated here.

| #   | Given / When                                              | Then                                                      | Class              |
| --- | --------------------------------------------------------- | --------------------------------------------------------- | ------------------ |
| S1  | `{ countryCodes: ["DE", "AT"] }` on a zone coded `["DE"]` | 200; the array is replaced exactly, and the name survives | happy + round-trip |
| S2  | an unknown id                                             | 404 `NOT_FOUND`                                           | notfound           |
| S3  | no cookie; an admin without `settings:manage`; a customer | 401, 403, 403 — and the zone unchanged                    | unauth + forbidden |

**Not applicable:** `conflict`, `list`, `ownership`, `feature-gate`, `locale`, `pii`, `ratelimit`.
