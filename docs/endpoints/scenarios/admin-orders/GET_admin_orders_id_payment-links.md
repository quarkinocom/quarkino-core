---
id: GET /admin/orders/{id}/payment-links
auth: admin
feature: "—"
test: test/endpoint/admin/order-payments-desk.test.ts
dependsOn:
  ["POST /admin/orders/{id}/payment-links", "DELETE /admin/orders/{id}/payment-links/{linkId}"]
settings: []
i18n: error messages only
notes: "🔴 The four link states asserted in ONE order. 🔴 An amount change leaves the link ROW untouched — the half the existing per-path test does not assert. 🔴 Reading is `orders.view`; minting and revoking are not."
---

# GET /admin/orders/{id}/payment-links — what the operator may see

- **Tier:** 2 · **Auth:** admin (`orders.view`)
- **Test:** `test/endpoint/admin/order-payments-desk.test.ts`
- **Also covered by:** `test/integration/order-payments.test.ts` — `AC8` pins the exact eight keys and
  the absence of the token; that is not repeated here.

## 🔴 Three rights across four endpoints, and this is the widest

Reading the links is `orders.view`. Minting and revoking are `order_desk.process`. Recording money is
`order_desk.payments.create`. So anyone who may look at an order may also see which links exist, for
how much, and whether each still works — deliberately, because nothing in the payload is payable and
the operator who answers the phone is not always the one who minted the link.

S6 asserts it as an **asymmetry** rather than as two unrelated statuses: the same `orders:manage`
actor reads 200, and is refused 403 by both the mint and the revoke. The property is the gap between
them, and a test of either half alone cannot see it. Sabotage confirms the direction that matters —
changing the mint route's `onRequest` from `deskProcess` to `view` turns it red.

## 🔴 The four states, all in one order

S1 mints four links on a **single** order and drives each to a different state, then asserts all four
in one object comparison.

The existing coverage asserts `amount_changed` on a link, singly. Four separate orders would pass
just as well against a status computed from the wrong link, or against a branch that falls through to
`live`; in one order those failures surface as a duplicate value. Sabotaged by making the expiry
comparison unreachable, the scenario reports `expired: 'live'` — the fall-through, named.

This is the **operator's half** of the enumeration rule. The payer is told one thing for every
refusal, so 404-for-missing and 410-for-expired cannot be used to learn which orders exist;
`POST /checkout/pay-link` carries that, and it is another bundle's endpoint. The operator is the
complement — they have to mint the replacement, so they are told exactly which it is.

## 🔴 The link ROW is untouched, which is the half that says why

The existing `AC1/AC2 — every amount-changing path invalidates the link, per path` already proves the
binding is evaluated at **use**: two of its four paths are bare `prisma.order.update` calls, so
nothing could have called an invalidation and the link is refused anyway. That settles the design
question and this document does not re-open it.

What it does not assert is that the link **row** is unchanged. S2 pins `revokedAt: null` and the
minted `amountCents` after an amount change. Sabotaged with the exact repair the assertion exists to
catch — a `updateMany` in `listPaymentLinks` that revokes any link whose amount no longer matches —
every existing assertion stays green and this one goes red. A link revoked at read could no longer be
told apart from one an operator revoked on purpose, and the audit trail would say nobody did it.

## The cache directive is one line in one handler

S3 pins `cache-control: private, no-store`. There is no `no-store` anywhere under `src/plugins/`, so
nothing sets it globally. The sibling `DELETE` returns the **same list payload** from the same
`listPaymentLinks` and sets nothing — the two cannot both be right, and today both are harmless
because nothing in the payload is payable. Which is why it is pinned rather than filed: the day the
list grows a field, the protection needs to already be a property under test.

| #   | Given / When                                   | Then                                               | Class              |
| --- | ---------------------------------------------- | -------------------------------------------------- | ------------------ |
| S1  | 🔴 four links, one driven to each state        | `live` · `expired` · `revoked` · `amount_changed`  | happy + round-trip |
| S2  | 🔴 the order total moved by a bare DB write    | `amount_changed`; `revokedAt` null; amount unmoved | round-trip         |
| S3  | any 200                                        | `cache-control: private, no-store`                 | headers            |
| S4  | an order with no links; an unknown order id    | 200 `{links: []}` — the same answer to both        | list-empty         |
| S5  | no cookie; a garbage token; `settings:manage`  | 401; 401; 403                                      | unauth             |
| S6  | 🔴 one `orders:manage` actor, all three routes | reads 200; mint 403; revoke 403                    | forbidden          |

**Not applicable:** `ownership`, `feature-gate`, `locale`, `ratelimit`, `conflict`, `validation`.

S4 is a deliberate absence rather than a gap, and is asserted so it stays deliberate. The handler does
no order lookup at all — it selects links by `orderId` — so there is no 404 and none is declared. It
is the only refusal on these four endpoints the operator is not given a reason for, and the only one
where giving them a reason would confirm which order ids exist.
