---
id: POST /checkout/preview
auth: public
feature: checkout
test: test/endpoint/checkout/preview.test.ts
dependsOn:
  - POST /cart/lines
  - GET /cart/shipping-quote
settings:
  - checkout_guest_enabled
  - shipping_free_threshold_basis
i18n: n/a
perf:
  notBenchable: "prices the basket a cookie names, and the benchmark's fixtures hold no basket with a priced line in a shipping zone; the work is the checkout's own pricing (`priceCheckout`), which the checkout's query budget already holds"
notes: "The order's money before it is placed: the same pricing as POST /checkout/, run by the same function, with nothing written. Its expectedTotalMinor is what the page sends to POST /checkout/, so a total that moved in between is a 409 and not a charge."
---

# POST /checkout/preview — scenarios

- **Auth:** public (`authenticateOptional`; the cart cookie is the credential, as on `POST /checkout/`)
- **Feature:** `checkout` · **Test:** `test/endpoint/checkout/preview.test.ts`

## Why it exists

A review step must show the total the order will be placed at: the lines, the codes, the delivery to
this address, the tax of this place, and what store credit covers. Before this route a page could
add those up itself, and miss a rule, or place the order to learn the total. The preview takes the
checkout's body without `consentAccepted` and answers
`{currencyCode, money{subtotalMinor, giftPackagingMinor, discountMinor, shippingMinor, taxMinor, totalMinor}, wallet, payableMinor, expectedTotalMinor}`.
A wrapping chosen in the basket is a line of the order, so its price is inside `subtotalMinor`;
`giftPackagingMinor` says how much of it (0 for none). The basket, the preview and the placed order
charge the same sum (`test/endpoint/cart/gift-packaging.test.ts` S3).

## One pricing, not two

`createOrderFromCart` and `previewCheckout` both call `priceCheckout`: the place check, the guest
membership check, the memberships, the retired units, the per-order caps, the cart view, the
composition (`composeOrder`, shared with the order desk) and the billing-country refusal. The
checkout then checks `expectedTotalMinor` and places; the preview stops there. A rule added to the
pricing reaches both, so S1 asserts the preview's figures are the placed order's, field by field.

## Writes nothing an order would

No order, no hold, no wallet hold, no audit, and an earlier unpaid order of the basket is not
superseded (S2; the checkout would cancel it). Two reads are not free of writes, and are the same as
the reads they reuse: the cart view prunes a line sold since and drops a code that no longer
applies, as `GET /cart/` does; and with `useWallet` a signed-in buyer's wallet is provisioned by
reading, as `GET /me/wallets/` does. With `useWallet`, `wallet{appliedMinor, shortfallMinor}` is what
the balance would cover, worked out by the checkout's own `resolveCheckoutWallet`, and nothing is
held (S5).

| #   | Given / When                                                                                                                                                                     | Then                                                                                                         | Class                  |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ---------------------- |
| S1  | 🔴 a basket, a method and an address; preview, then `POST /checkout/` with its figure                                                                                            | 200; every money field equals the placed order's; before the checkout, no order and no hold exist            | happy + round-trip     |
| S2  | an unpaid order of the basket exists; preview                                                                                                                                    | 200; that order is still pending, not superseded                                                             | round-trip             |
| S3  | no method for a basket that ships; a guest where `checkout_guest_enabled` is off                                                                                                 | 400 naming the method; 403                                                                                   | validation + forbidden |
| S4  | the body sends `consentAccepted`                                                                                                                                                 | 400 naming it: consent belongs to placing the order                                                          | validation             |
| S5  | 🔴 `useWallet` with 30.00 of credit                                                                                                                                              | 200; `appliedMinor` 3000, `shortfallMinor` the total less 3000, `payableMinor` the same; no wallet hold row  | happy + round-trip     |
| S6  | 🔴 a preview with `useWallet`; the order sent with its `money.totalMinor`, without `useWallet` and with it; and with its `payableMinor` (`preview-figures.test.ts`)              | 201 twice: the total compared is the one before store credit; `payableMinor` is 409 `checkout.price_changed` | round-trip + conflict  |
| S7  | 🔴 a zone on a province; `GET /cart/shipping-quote` and a preview with the `divisionId` of a city in it, of a city outside it, and with no `country` (`preview-figures.test.ts`) | the province's rate, the same in both; the country's rate; 400                                               | happy + validation     |

**Not applicable:** `unauth` (public: a guest previews their own basket), `notfound` (an unknown
cart token is no token, as on `POST /checkout/`; the `checkout` switch off is the feature's 404),
`conflict` (a read: a piece held by another basket is the checkout's 409, which the preview answers
the same way because it is the same step), `list` (one answer), `ratelimit` (20 a minute, the
checkout's tier, not exhausted here), `pii` (the body is amounts and a currency; nothing about the
buyer), `locale` (no translatable string is produced).
