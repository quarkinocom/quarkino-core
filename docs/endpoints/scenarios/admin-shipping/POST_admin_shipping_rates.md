---
id: POST /admin/shipping/rates
auth: admin
feature: "—"
test: test/endpoint/admin/shipping-zones-and-rates.test.ts
dependsOn:
  - POST /admin/shipping/zones
settings: []
i18n: error messages only
notes: "#851 closed: `currencyCode` must be one the shop can convert to its default, or the write is a 422 naming the field; an omitted one is the shop's default rather than a hardcoded EUR, and every rate surface carries `currencyQuotable`. Zero is a real rate, not an absent one."
perf:
  notBenchable: "one rate per (method, zone) pair, so every request after the first is a 409 — a bench would measure the conflict path and the harness's 99%-2xx floor refuses the record"
---

# POST /admin/shipping/rates — pricing one (method, zone) pair

- **Tier:** 4 · **Auth:** admin (`shipping.create` ← `shipping:manage`)
- **Test:** `test/endpoint/admin/shipping-zones-and-rates.test.ts`

## 💰 The currency is checked at write time now (#851)

`createShippingRate` used to check that the method exists and that the zone exists, and never looked at
`currencyCode`; the schema bounds it to three characters and nothing else. At quote time
`buildConverter` finds no exchange rate, keeps the number **unchanged** and flags it `approximate`, so
the raw integer reached the storefront as the order currency's minor unit:

| Authored                                     | Quoted on an EUR shop, before                             |
| -------------------------------------------- | --------------------------------------------------------- |
| `5000` `"XYZ"` — no such currency            | `amountMinor: 5000, currencyCode: "EUR"` → **€50**        |
| `5000000` `"IRR"` — active, no exchange rate | `amountMinor: 5000000, currencyCode: "EUR"` → **€50,000** |

Both are **422 naming `currencyCode`** now, and told apart: "this is not a currency the shop trades in"
and "there is no exchange rate from it to your default" are two different screens to go and fix.

**The anchor is the shop's default currency**, because the order's is not knowable while a rate is
being authored. A rate convertible to the default but not to some third currency a customer picked
still reaches the `approximate: true` fallback — which is exactly the last resort the issue said to
keep, and **S8b asserts it is unchanged** by deleting the exchange rate out from under a rate that was
convertible when it was written.

**The shop's own default needs no exchange rate to itself** (S11), and a shop that has configured no
default currency at all is left exactly as it was: `quoteShipping` answers such a shop by falling back
to EUR rather than failing a customer's quote, so there is no anchor to validate against and the guard
stands aside rather than blocking a shop mid-setup.

## 🔴 An omitted currency was a hardcoded EUR (beyond the issue)

`createRate` wrote `data.currencyCode ?? "EUR"` — a hardcoded currency in the one subsystem whose own
service opens by saying it never falls back to one, because _"silently pricing in the wrong currency is
worse than a failed request"_. On a shop whose default is IRR, omitting the field stored a **EUR** rate
that then had to be converted, from an operator who had typed no currency at all. The service resolves
the default before the repository is reached (S12); the constant survives in the repository for the
no-registry case, which is the only path that can still reach it.

## §6.6: the rates already stored unquotable

Every rate surface carries **`currencyQuotable`** beside `currencyCode` — the `taxClassResolved`
precedent from #904, one row over. Refusing to serve such a rate would take a delivery option away
from a live shop with no warning, and refusing an unrelated edit punishes whoever opens the row next;
so the disagreement is published where an operator already looks. It is named for convertibility rather
than resolution because a currency can resolve perfectly well and still have no rate to the default,
which is the commoner and the more expensive of the two failures.

## Zero is a rate; absent is not

A rate of `0` is the EU-free promise, and it must be **offered**. A method with no rate for a zone is
not offered at all. The two states are one row apart and mean opposite things, so S2 asserts the zero
rate reaches the offers list and the delete document's S1 asserts the absent one does not.

## The pair, and which half was wrong

`(methodId, zoneId)` is unique, so a second rate for one pair is a 409. S4 asserts that a missing
method and a missing zone produce **different** 404 envelopes — the two send an operator to two
different screens, and one refusal for both would make the more common mistake the harder to diagnose.

S5's concurrent half is green, and deliberately so: `createShippingRate` catches the unique violation
and maps it. That is the same guard `deleteShippingRate` next door lacks, which is #842 — so this
scenario is the positive control for it.

| #   | Given / When                                                       | Then                                                                                             | Class                 |
| --- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ | --------------------- |
| S1  | a rate of 1500 with no currency named                              | 201; persisted in the shop's default currency — an omitted currency is still a currency          | happy + round-trip    |
| S2  | 🔴 a rate of **0** on an EU zone                                   | 201, persisted; and `GET /shipping/offers?country=IT` offers it at zero                          | happy + round-trip    |
| S3  | no `methodId`; `amountMinor: -1`; `currencyCode: "EU"`             | 400 naming each; nothing written                                                                 | validation            |
| S4  | 🔴 a method id that matches nothing; then a zone id that does not  | 404 both, with **different** envelopes                                                           | notfound              |
| S5  | the same pair twice; then the same payload twice concurrently      | 409; then one 201 and one 409 — the unique index is mapped, unlike the delete's (#842)           | conflict + round-trip |
| S6  | any successful create                                              | one audit row, `targetType: "shipping"`, the resource in metadata                                | round-trip            |
| S7  | no cookie; then an admin without `shipping:manage`                 | 401, 403, and no row written by either                                                           | unauth + forbidden    |
| S8  | 💰 `5,000,000` `IRR` on a shop that HAS an IRR→EUR rate            | 201, `currencyQuotable: true`; the offer reads **100** EUR cents — the number moved              | round-trip            |
| S8b | 💰 the same rate, then its IRR→EUR rate deleted                    | the offer keeps `5000000` and `approximate: true`; the admin list says `currencyQuotable: false` | round-trip            |
| S9  | 💰 `"XYZ"` (no such currency) and `"IRR"` (no rate to the default) | 422 both naming `currencyCode`, with **different** messages; nothing written                     | validation            |
| S10 | an INACTIVE currency that does have an exchange rate               | 422 naming `currencyCode`, refused for being inactive rather than unconvertible                  | validation            |
| S11 | `"eur"` on a EUR shop with no exchange rates at all                | 201, upper-cased — the default needs no rate to itself                                           | happy + round-trip    |
| S12 | 🔴 no currency named, on a shop whose default is IRR               | 201 persisted as **IRR**, not the repository's hardcoded EUR                                     | round-trip            |

**Not applicable:** `list`, `ownership` (instance-wide by ruling), `feature-gate`, `locale`, `pii`,
`ratelimit` (admin default tier).
