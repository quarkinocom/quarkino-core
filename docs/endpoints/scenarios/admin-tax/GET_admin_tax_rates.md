---
id: GET /admin/tax/rates
auth: admin
feature: "—"
test: test/endpoint/admin/tax.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "Guarded by `tax.list`, which expands from `settings:manage` — as do `tax.create` and `tax.edit`, so no actor distinguishes the three."
---

# GET /admin/tax/rates — the effective-dated rates and what they come to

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

## The effective percentage is why this is not a table dump

A rate is a list of components, and a compound rate's percentages do not add up by inspection —
`admin-tax.test.ts` proves the compound arithmetic. This list reports the computed
`effectivePercent` beside the components so an operator reads one number rather than doing the
arithmetic. S1 asserts the field is present, which is the part a client depends on.

| #   | Given / When                                              | Then                                    | Class              |
| --- | --------------------------------------------------------- | --------------------------------------- | ------------------ |
| S1  | one rate                                                  | 200; the row carries `effectivePercent` | happy + list       |
| S2  | two classes with a rate each, filtered by `classKey`      | 200; only the asked-for class's rate    | list               |
| S3  | no cookie; an admin without `settings:manage`; a customer | 401, 403, 403                           | unauth + forbidden |

**Not applicable:** `round-trip` (read-only), `conflict`, `notfound`, `ownership`, `feature-gate`,
`locale`, `pii`, `ratelimit`.
