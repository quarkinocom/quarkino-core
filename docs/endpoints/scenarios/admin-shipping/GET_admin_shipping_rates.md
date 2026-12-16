---
id: GET /admin/shipping/rates
auth: admin
feature: "—"
test: test/endpoint/admin/shipping-zones-and-rates.test.ts
dependsOn:
  - POST /admin/shipping/rates
settings: []
i18n: error messages only
notes: "The only list in this bundle with NO date range — a rate carries no timestamps, deliberately. It also shows `currencyCode` with no indication of whether it can be converted (#851)."
---

# GET /admin/shipping/rates — the price table

- **Tier:** 4 · **Auth:** admin (`shipping.list` ← `shipping:manage`)
- **Test:** `test/endpoint/admin/shipping-zones-and-rates.test.ts`

## No timestamps, and therefore no date filter

`ShippingRate` has no `createdAt` or `updatedAt`. Its list contract says why: a rate is _a price on a
(method, zone) pair, not an event_, so there is nothing to bound it by and nothing to sort on but the
amount and the key.

That makes this the one list in the bundle where `?createdFrom=` must be a **400**. S3 asserts it, and
the reason it is worth a scenario rather than a footnote is what the alternative looks like: a
querystring that quietly ignored an unknown filter would hand back an unfiltered page that the
operator believes is filtered. `additionalProperties: false` is what makes the refusal happen, and this
is the endpoint where a reviewer is most likely to think a date range was simply forgotten.

## What the row says about its own currency (#851, §6.6)

The row is `id, methodId, zoneId, amountMinor, currencyCode`, plus **`currencyQuotable`** since #851.
Before it, a rate reading `5000000 IRR` and a rate reading `1500 EUR` looked equally well-formed here,
and one of them was quoted to a customer as **€50,000** — this is the screen an operator audits the
price table from, and it said nothing.

New writes in such a currency are refused outright, so a `false` on this list means one of two things:
a row stored before the guard existed, or one whose exchange rate has since gone. Both are real, and
both are the operator's to fix; taking the rate out of service instead would remove a delivery option
from a live shop with no warning (§6.6).

One query per DISTINCT currency on the page rather than one per row — a price table is one row per
(method, zone) and they share a handful of currencies.

| #   | Given / When                                                 | Then                                                                                    | Class              |
| --- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------- | ------------------ |
| S1  | one rate of 1250 on a (method, zone) pair                    | 200; the row carries both ids, the amount, `currencyCode: "EUR"` and `currencyQuotable` | happy              |
| S2  | no rates                                                     | 200 with `rates: []`, `total: 0`                                                        | list               |
| S3  | 🔴 `?createdFrom=2020-01-01`, then `?sort=createdAt`         | 400 both — a rate has no timestamps, so neither is a valid parameter                    | validation + list  |
| S4  | two rates, 100 and 9900; `?sort=amount` then `?sort=-amount` | the two pages are exact reverses of each other                                          | list               |
| S5  | `?page=0`, `?pageSize=101`; then `?page=4` past the end      | 400 for each bound; then 200 with `[]` and a truthful `total`                           | validation + list  |
| S6  | no cookie; a customer; an admin without `shipping:manage`    | 401, 403, 403                                                                           | unauth + forbidden |

**Not applicable:** `round-trip` (no write), `conflict`, `notfound` (no id in the request),
`ownership` (instance-wide by ruling), `feature-gate`, `locale`, `pii`, `ratelimit` (admin default).
