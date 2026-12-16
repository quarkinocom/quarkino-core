---
id: PATCH /admin/shipping/rates/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/shipping-zones-and-rates.test.ts
dependsOn:
  - POST /admin/shipping/rates
settings: []
i18n: error messages only
notes: "The one PATCH in this bundle that is NOT partial — `amountMinor` is required. Repricing reaches the next quote and never an already-placed order (issue AC 4). Since #851 a currency the shop cannot convert is a 422 and the stored rate does not move."
---

# PATCH /admin/shipping/rates/{id} — repricing

- **Tier:** 4 · **Auth:** admin (`shipping.edit` ← `shipping:manage`)
- **Test:** `test/endpoint/admin/shipping-zones-and-rates.test.ts`

## Not a partial update, unlike every other PATCH here

`updateRateBodySchema` **requires** `amountMinor`. An operator changing only the currency has to
restate the price. That is unusual on this surface — the zone PATCH accepts `{}` and changes nothing —
and it is pinned by S2 rather than left to be discovered, because the failure mode of assuming it is
partial is a 400 on a request that looks obviously valid.

The pair is not editable at all: `methodId` and `zoneId` are absent from the update schema, so a rate
cannot be moved between zones. Re-pricing the other pair means deleting and creating.

## Two directions, and both need asserting

**Forward:** a new price must reach the next quote. S4 reads `GET /shipping/offers` before and after,
because a repricing that persisted and did not reach the resolver is the silent half of the same
failure #830 is about on coupons — 200, the value echoed, and the storefront unchanged.

**Backward:** a new price must not reach an order already placed. S5 asserts the order's
`shippingCents` and `totalCents` after a reprice **and** after deleting the rate outright. This holds
structurally — `Order.shippingCents` is a plain column snapshotted at checkout, and the order carries
no relation to the rate — which is exactly why it is worth a scenario. Properties that hold by accident
of the schema are the ones a later relation quietly breaks.

## 💰 The currency is checked here too (#851)

A rate authored correctly could be **moved** into an unconvertible currency by this endpoint, with the
same silence as the create — and the amount travels in the same request, so the call that breaks the
currency is the one that multiplies the number. `updateShippingRate` runs the create's guard now, and
S7 asserts the half a status code cannot: **neither** the price nor the currency moved, because a
refusal that had already written the amount would leave a rate five thousand times its price in a
currency the operator was just told they could not use.

**The `currencyQuotable` flag is about the ROW, not about the request** (§6.6). An edit that does not
mention the currency leaves an unquotable stored one exactly where it was, and S8 asserts the 200 still
reports `false` — otherwise the one screen an operator uses to fix the price is the screen that tells
them everything is fine.

| #   | Given / When                                                                | Then                                                                     | Class                 |
| --- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------ | --------------------- |
| S1  | `{ amountMinor: 2500 }` on a rate of 1000                                   | 200; the amount moves and the pair and currency do not                   | happy + round-trip    |
| S2  | 🔴 `{ currencyCode: "USD" }` alone; then `{ amountMinor: -5 }`              | 400 naming `amountMinor` both times — this PATCH is not partial          | validation            |
| S3  | 🔴 a missing id with a valid body; then with a negative amount              | 404, then **400** — the schema is checked before the handler             | notfound + validation |
| S4  | 🔴 a rate of 1000 repriced to 4200                                          | the offers endpoint reads 1000 before and 4200 after                     | round-trip            |
| S5  | 🔴 a PAID order of 1000 shipping, then the rate moved to 9999, then deleted | the order keeps `shippingCents: 1000` and its total, through both        | round-trip            |
| S6  | no cookie; then an admin without `shipping:manage`                          | 401, 403, and the price is unchanged after both                          | unauth + forbidden    |
| S7  | 💰 repricing into `"XYZ"`, then into unconvertible `"IRR"`                  | 422 both naming `currencyCode`; neither the price nor the currency moved | validation            |
| S8  | 💰 a row stored in an unquotable currency, repriced without naming one      | 200, and the answer still reads `currencyQuotable: false`                | round-trip            |

**Not applicable:** `list`, `conflict` (the pair is not editable, so nothing here can collide),
`ownership` (instance-wide by ruling), `feature-gate`, `locale`, `pii`, `ratelimit` (admin default).
