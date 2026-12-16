---
id: PATCH /admin/campaigns/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/campaigns.test.ts
dependsOn:
  - POST /admin/campaigns/
settings:
  - campaigns_max_discount_percent
i18n: error messages only
notes: "An explicit null now reaches the validator (#831, W7.26): `startsAt`, `endsAt` and `currencyCode` are resolved with `patchedValue`, so clearing a start and pulling the end earlier is one request — and clearing a FIXED campaign's currency is a 422 rather than a sale that matches nothing. `key` is immutable."
---

# PATCH /admin/campaigns/{id} — changing a sale that may already be running

- **Tier:** 4 · **Auth:** admin (`coupons.edit` ← `coupons:manage`)
- **Test:** `test/endpoint/admin/campaigns.test.ts`

## Validation reads the MERGED campaign, not the body

`validate(body, existing)` falls back to the stored row for every field the body omits, which is the
only correct way to check a partial update: a PATCH naming `value` alone must have the ceiling applied
using the **existing** `discountKind`, and a PATCH naming `endsAt` alone must be judged against the
**existing** start. S4 asserts both, because a validator that only looked at the body would let a 95%
sale and an inverted window through and would pass every test written with a complete payload.

## …and an explicit null is not an omission (#831 — repaired in W7.26)

The merge was written with `??`:

```ts
const startsAt = parseDate(body.startsAt, "startsAt") ?? existing?.startsAt ?? null;
```

`parseDate` returns `undefined` for an absent field and `null` for an explicit one — exactly the
distinction the caller needs — and `??` collapsed both onto the stored value. So clearing a start
date and pulling the end date earlier in one request was refused, naming `endsAt`, for a constraint
the same request had already removed:

```
PATCH { "startsAt": null, "endsAt": "2025-01-01T00:00:00.000Z" }
→ 422 { "endsAt": "The end of the sale must come after its start." }
```

The write path had always been right — `startsAt === undefined ? {} : { startsAt }` — so the write
and its own validation disagreed about what `null` meant. The three nullable properties `validate`
reads are `patchedValue` now. S8 is the reported request; S3, which clears **both** ends, is why the
defect was narrow enough to survive.

### The same `??`, costing the opposite thing

`currencyCode` ran the other way round. `{ "currencyCode": null }` on a FIXED campaign passed the
"a non-percentage sale must name a currency" guard **on the stored currency**, and the write then
cleared it. That answered 200 and stored a campaign `campaignMatches` compares against the cart's
currency and never matches — a sale that applies to nothing, while the admin list still reads
`active: true`. S11 pins the refusal, and pins its other half: clearing the currency **together**
with a move to `PERCENT` is accepted, because the campaign the request leaves behind does not need
one. That pair is what makes it a guard on the resulting state rather than on the stored kind.

`scope`, `targets`, `discountKind` and `value` keep their `??` and are listed in
`test/endpoint/_meta/patch-null-clears.test.ts` with the reason each is safe: none of them is
nullable in `campaignProps`, so a `null` is a 400 before the service runs.

### Why the registry did not catch this in wave 6

It swept `?? existing.<column>`, and this service writes `?? existing?.<column>` — the stored row is
a parameter the create path does not supply, so the fallback is optional-chained. Seven fallbacks in
one function, none of them ever put to the question. The matcher now takes the four names this
codebase gives a stored row, with or without the `?.`, which is also how the same defect was found
on `PUT /admin/tax/customers/{userId}/tax-profile`.

## `key` is immutable, and the refusal is better than the alternative

`key` is on the create body and absent from `updateCampaignBodySchema`, which is
`additionalProperties: false` — so sending one is a 400 rather than a silent no-op. That is the right
way round: a campaign key is referenced from the storefront, and an operator who believed a rename
succeeded would be worse off than one who was told it is not possible.

## Both sides in the audit

The service returns `{ before, after }` specifically so the audit row can carry both, and the route
records them. "Who put the bags on sale at 40%, and when" is a question asked months later, and "it
was changed" without the old value answers none of it. S6 asserts both numbers are in the metadata.

| #   | Given / When                                                                   | Then                                                                          | Class              |
| --- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- | ------------------ |
| S1  | `{ value: 2000 }` on a named campaign                                          | 200 with `percent: 20`; only `value` moves, and name and key are unchanged    | happy + round-trip |
| S2  | 🔴 `{ key: "new-key" }`                                                        | 400 — `key` is not on the update schema, so it is refused rather than ignored | validation         |
| S3  | `{ startsAt: null, endsAt: null }` on a windowed campaign                      | 200; both clear — an open-ended sale                                          | round-trip         |
| S4  | 🔴 `{ value: 9500 }` naming no kind; then `{ endsAt }` before the stored start | 422 both — the merged campaign is what is checked                             | validation         |
| S5  | an id matching nothing, with a valid body and then an invalid one              | 404 both — the id is resolved before the body is judged                       | notfound           |
| S6  | any successful update                                                          | one `campaign.write` audit row carrying **both** the old and the new value    | round-trip         |
| S7  | no cookie; then an admin without `coupons:manage`                              | 401, 403, and the campaign is unchanged after both                            | unauth + forbidden |
| S8  | 🔴 `{ startsAt: null, endsAt: <earlier> }` in one request                      | 200 and both persist (#831)                                                   | round-trip         |
| S9  | a window the request itself inverts, from either end                           | 422 naming `endsAt`, three ways — the check survives the null repair          | validation         |
| S10 | absent / null / a value, for each of the four nullable properties              | 200 each, and the row holds the stored / cleared / new value                  | round-trip         |
| S11 | 🔴 `{ currencyCode: null }` on a FIXED campaign, then with `discountKind`      | 422 naming `currencyCode`, then 200 — the guard reads the resulting state     | validation         |

**Not applicable:** `list`, `conflict` (`key` cannot be changed, so nothing here can collide),
`ownership` (instance-wide by ruling), `feature-gate`, `locale`, `pii`, `ratelimit` (admin default).
