---
id: POST /admin/orders/{id}/payment-links
auth: admin
feature: "—"
test: test/endpoint/admin/order-payments-desk.test.ts
dependsOn: ["GET /admin/orders/{id}/payment-links"]
settings: []
i18n: error messages only
notes: "400 on a supplied amount and on `ttlHours: 0`, declared since #994. The hash-and-token-once property is NOT re-asserted here — it already has a stronger test; see below."
---

# POST /admin/orders/{id}/payment-links — minting a link the customer pays through

- **Tier:** 2 · **Auth:** admin (`order_desk.process`)
- **Test:** `test/endpoint/admin/order-payments-desk.test.ts`
- **Also covered by:** `test/integration/order-payments.test.ts` — the M39 T39.5 pass

## What is already tested, and is deliberately not tested again

`AC8 — only a HASH is stored, and the token comes back exactly once` asserts the token's length, that
the stored row's `tokenHash` is not the token, that the token appears nowhere in the serialised row,
that the list does not contain it afterwards, and the list's exact eight keys — in one scenario.
`AC3 — the operator is told exactly why, and can mint a replacement in one action` covers
`replaceExisting`, and additionally asserts exactly one unrevoked link survives.

The first draft of this document had its own versions of both. They were weaker, and two tests of one
rule disagree the day the rule changes. What is here is what was missing.

## The 400s it refuses with, declared since #994

`{ amountCents: 1 }` is refused **400 `REQUEST_VALIDATION`**, and so is `{ ttlHours: 0 }`. The route
declares 201, 401, 403 and 404.

The first is worth having for more than the status. The amount is bound at mint **from the order** and
is not the caller's to supply; a body property the route accepted and ignored would be a link minted
for an amount nobody chose. The closed schema is the whole control, and sabotage confirms it: flipping
`additionalProperties` to `true` on `paymentLinkMintBodySchema` turns the scenario red on its own.

## The refusals are asserted to have minted nothing

S2 and S3 both count `PaymentLink` rows afterwards. A 404 or a 403 that had already minted would be
the same 404 or 403, and the row it left behind would be a working bearer credential against an order
the caller was just told they may not touch.

| #   | Given / When                                | Then                                                | Class      |
| --- | ------------------------------------------- | --------------------------------------------------- | ---------- |
| S1  | 🔴 `amountCents` supplied; `ttlHours: 0`    | **400** ×2 — declared since #994                    | validation |
| S2  | an order id that does not exist             | 404; nothing minted                                 | notfound   |
| S3  | no cookie; a garbage token; `orders:manage` | 401; 401; 403; nothing minted                       | unauth     |
| S4  | 🔴 a draft                                  | **409** `order_payment.order_draft`; nothing minted | conflict   |

S4 is in `test/integration/order-payments.test.ts` (#9, F-110). A draft is not finalised: no stock is
held for it and the workflow has no move from it to paid, so money paid through its link landed on
the ledger with nowhere to go. A link minted before the order went back to a draft is refused when it
is used (`POST /checkout/pay-link`).

**Not applicable:** `list`, `ownership`, `feature-gate`, `locale`, `ratelimit`.
`pii` — the 201 is the one place the token is allowed to be, and the existing AC8 scenario is what
holds that line.

## The address, and the orders that take none (#348)

| #   | Given / When                                            | Then                                                                             | Class    |
| --- | ------------------------------------------------------- | -------------------------------------------------------------------------------- | -------- |
| L1  | `payment_link_path` empty (the default)                 | 201, `url: null`                                                                 | happy    |
| L2  | 🔴 `/pay/{token}`                                       | 201, `url` is `storefront_url` with that path and this token; no list repeats it | happy    |
| L3  | 🔴 a paid order, with `replaceExisting` and a live link | 409 `checkout.order_not_payable`; the live link is not revoked                   | conflict |
| L4  | 🔴 a cancelled order                                    | 409 `order_payment.order_ended`                                                  | conflict |

## The balance of an order that was paid (#79)

Tested in `test/integration/order-balance-online.test.ts`.

| #   | Given / When                                          | Then                                                                          | Class     |
| --- | ----------------------------------------------------- | ----------------------------------------------------------------------------- | --------- |
| B1  | 🔴 paid, then edited until it owes 250                | 201 with `amountCents: 250`; the state does not matter while it has not ended | happy     |
| B2  | 🔴 the same order delivered, closed, or a draft again | 409; nothing minted                                                           | conflict  |
| B3  | 🔒 an operator of another organisation                | 404; nothing minted                                                           | ownership |
