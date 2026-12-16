---
id: GET /admin/tax/classes
auth: admin
feature: "—"
test: test/endpoint/admin/tax.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "Guarded by `tax.list`, which expands from `settings:manage` — as do `tax.create` and `tax.edit`, so no actor distinguishes the three."
---

# GET /admin/tax/classes — listing the classes a line can be taxed under

- **Tier:** 3 · **Auth:** admin (`tax.list` ← `settings:manage`)
- **Test:** `test/endpoint/admin/tax.test.ts`

## What the guard scenario here can and cannot prove

Before this bundle, eight of the ten tax endpoints had no test asserting they were guarded at all —
`test/integration/admin-tax.test.ts` checks `GET` and `POST /classes` and nothing else. Every one of
the ten now asserts the three refusals: a guest, an admin holding a different capability, and a
customer.

🔴 That is the whole of what it establishes. The routes name three permissions — `tax.list`,
`tax.create`, `tax.edit` — and all three resolve to one capability, because `settings:manage` grants
MANAGE over the whole `tax` resource. **No actor holds one and not another**, so a write endpoint
re-guarded with the read permission is invisible to any test written against actors. Verified by
sabotage: re-guarding `PATCH /admin/tax/rates/{id}` with `can_list` left this file and the existing
integration suite both fully green.

A permission test can only distinguish permissions that some actor distinguishes. Catching that swap
needs a different instrument, and it is recorded here rather than left as an implied guarantee.

| #   | Given / When                                              | Then                                                                   | Class              |
| --- | --------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------ |
| S1  | two classes                                               | 200; both listed with pagination meta                                  | happy + list       |
| S2  | none                                                      | 200 with an empty list — a shop before its first class is not an error | list               |
| S3  | no cookie; an admin without `settings:manage`; a customer | 401, 403, 403                                                          | unauth + forbidden |

**Not applicable:** `round-trip` (read-only), `validation`, `conflict`, `notfound`, `ownership`,
`feature-gate`, `locale`, `pii`, `ratelimit`.
