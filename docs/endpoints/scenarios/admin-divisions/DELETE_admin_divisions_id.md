---
id: DELETE /admin/divisions/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/divisions.test.ts
dependsOn:
  - POST /admin/divisions/
settings: []
i18n: the refusals are keyed messages
notes: "Only a leaf, and only one no published promotion names. The foreign key is the wall; the check exists so the refusal is a sentence."
perf:
  notBenchable: "deleting is not idempotent — after the first request every other one measures the 404"
---

# DELETE /admin/divisions/{id} — scenarios

- **Auth:** admin · **Permission:** `divisions.destroy` (expanded from `settings:manage`)
- **Test:** `test/endpoint/admin/divisions.test.ts`

## Two refusals, and neither is the database's

The foreign key is `Restrict`, so a place with children cannot be removed at all — but a bare constraint
violation reaches the operator as a 500 with nothing to act on. The service checks first so the refusal
names the reason and says what to do, and the constraint stays as the wall behind it for every writer
that never passes through the service.

The second refusal is the declared answer rather than a side effect: deleting a place a **published
promotion** gates on would leave the frozen rule naming an id that resolves to nothing, and every code
behind that promotion would stop applying — silently, with nothing for anybody to read. So it is refused
and the operator retires the promotion first.

| #   | Given / When                                       | Then                                                                                       | Class                 |
| --- | -------------------------------------------------- | ------------------------------------------------------------------------------------------ | --------------------- |
| S1  | an unknown id; then a leaf; then the same id again | 404, 204 with the row gone, 404 — a place already gone is not one this endpoint can remove | notfound · round-trip |
| S2  | an id longer than the column holds                 | 400 naming `id` — refused by the shape before the tree is asked                            | validation            |
| S2b | an admin without `settings:manage`, then no cookie | 403, then 401; the row survives both                                                       | forbidden · unauth    |
| S3  | a place that still contains others                 | 400 naming the reason and what to do — not a constraint violation                          | conflict              |
| S4  | a leaf                                             | 204, and the act is recorded                                                               | round-trip            |

Rows S3 and S4 are proved by the blocks this file already carried from M54 T54.4 and are referenced
rather than rewritten. The published-promotion refusal is asserted by the promotion milestone's own
suite, which owns the fixture that publishes one.

**Not applicable.** `validation` (one bounded path parameter), `list`, `feature-gate`, `locale`, `pii`,
`ratelimit`, `ownership`.

## A shipping zone that names the place, and the translations (F-323, F-325)

`test/endpoint/admin/divisions-tree.test.ts`. A shipping zone keeps places as bare ids, so deleting one
would narrow the zone and quote its customers as if the place had never been in it. The delete is now
refused with **409 `geo.named_by_shipping_zone`**, naming the zones (of any organisation: places belong
to the instance), and the zone is left as it was. The checkout's tolerance of an id that resolves to
nothing is unchanged: it is for ids that were removed by any other writer. Deleting a place also deletes
its `Translation` rows in the same transaction.
