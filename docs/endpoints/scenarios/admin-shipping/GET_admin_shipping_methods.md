---
id: GET /admin/shipping/methods
auth: admin
feature: "—"
test: test/endpoint/admin/shipping-carriers-and-methods.test.ts
dependsOn: [POST /admin/shipping/methods]
settings: []
i18n: error messages only
notes: "Rows carry `taxClassResolved` (#904) and, since #911, `formResolved` and `mediaAssetResolved` — so a method pointing at anything that does not exist SAYS so, and an operator finds out before a customer cannot check out."
---

# GET /admin/shipping/methods — the shipping options the shop offers

- **Tier:** 4 · **Auth:** admin (`shipping.list` ← `shipping:manage`)
- **Test:** `test/endpoint/admin/shipping-carriers-and-methods.test.ts`

## No mapper, so the response schema is the contract

`listShippingMethods` returns `rows` straight from `listMethodsPage`. Unlike the carriers next door,
nothing reshapes a method on the way out — which means the Fastify response schema is the only thing
deciding what is published, and a column added to the model appears here the moment it is added to
`methodSchema`. S1 asserts the flag set explicitly (`requiresAddress`, `requiresPickupLocation`,
`requiresSlot`, `producesShipment`, `chargesRate`) rather than spot-checking two of them, because
those five are what the storefront branches on and a wrong default is a silently wrong offer.

## 🔴 A broken method used to look exactly like a working one (#911, #904)

`formId`, `mediaAssetId` and `taxClassKey` are plain string columns with no relations and no
validation on write. A method could therefore reference a form that was deleted, an asset that never
existed and a tax class nobody registered, and this endpoint listed it with no distinction of any
kind — the operator's only signal was a customer who is never asked a required question (#911) or a
fee taxed under the wrong class (#904).

**All three are fixed now.** `POST`/`PATCH` refuse an unknown `taxClassKey` (#904) and an unknown
`formId` or `mediaAssetId` (#911), and every row here carries `taxClassResolved`, `formResolved` and
`mediaAssetResolved` beside the values — so a method stored **before** those checks reads as broken
instead of reading as fine. The values themselves are still shown: an operator reconciling a method
needs to see the wrong one in order to correct it.

🔴 **`formResolved` is the half that arrives first.** Since #911 a dangling form REFUSES the checkout
rather than skipping the question, so without this flag an operator's first news of the problem is a
customer who cannot pay.

That is §6.5's answer, and the two it rejects are worth recording. Refusing the next write on such a
method punishes an operator for a row they may not have written, and blocks them from fixing a typo
in a title until they have chosen a tax class they may know nothing about. A one-off report is a
script nobody runs twice. Publishing the verdict where an operator already looks is the same move
#943 made for the drifted wallet counter.

S4 asserts all three in one scenario, on a row written straight into the database — which is what that
population is: the methods a shop stored before the checks existed. It used to assert the opposite for
two of them (`not.toHaveProperty("formResolved")`), and was rewritten rather than un-skipped: a
scenario that pins the absence of a fix goes green by the fix not existing.

## Whether anybody can be offered it (#222)

A method with no price, or left out of the shop's allowed methods, looked like any other in the list and
was never offered. Each method now says `offerable`, and `notOfferedReason` when it is not; `pricedBy`;
its `rateCount` and `zoneCount`; and `priceFrom`, the lowest usable zone rate in each currency, never one
across two. A method with rate rules has no "from": its fee needs a basket. It is what can be told
without an order, so a gate or a carrier may still refuse one. The same fields are on a method's own read
and on its writes. S7 and S8 (`test/endpoint/admin/shipping-method-offers.test.ts`) hold them to what
`GET /shipping/offers` answers.

| #   | Given / When                                                                                  | Then                                                                                                                                                               | Class              |
| --- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------ |
| S1  | two methods with different flags and `sortOrder`                                              | 200; ordered by `sortOrder` then `title`; all five capability flags present and correct                                                                            | happy + list       |
| S2  | no methods                                                                                    | 200; `methods: []`, `total: 0`                                                                                                                                     | list               |
| S3  | `sort=-title`; then `sort=createdAt`; then `sort=rules`                                       | the two sort as asked; the third 400s naming `sort` — the allow-list is an enum                                                                                    | validation + list  |
| S4  | 🔴 a method with a deleted `formId`, a fake asset and tax class                               | 200; all three values come back verbatim and all three `*Resolved` flags are `false` — **#904**, **#911**                                                          | list               |
| S4b | a method pinning a real class, and one pinning none                                           | both `taxClassResolved: true` — no key is not a broken key                                                                                                         | list               |
| S5  | `pageSize=1&page=2`; then `pageSize=0`; then `pageSize=101`                                   | one row and `total: 2`; then 400; then 400 — the cap is 100                                                                                                        | validation + list  |
| S7  | 🔴 methods priced by zones, by rules, collected, unpriced, switched off, with an unknown rule | `offerable` with `notOfferedReason`, `pricedBy`, `rateCount`, `zoneCount`, `priceFrom` per currency; the offerable ones are the ones `GET /shipping/offers` offers | list               |
| S8  | 🔴 no zone; an allow-list without the method; shipping switched off                           | `no_zone`, `not_allowed`, `shipping_inactive`, and the storefront offers none                                                                                      | list               |
| S6  | no cookie; an admin without `shipping:manage`; a customer                                     | 401, 403, 403                                                                                                                                                      | unauth + forbidden |

**Not applicable:** `round-trip` (read-only), `conflict`, `notfound`, `ownership` (instance-wide by
ruling), `feature-gate`, `locale`, `pii` (a method holds no personal data), `ratelimit`.
