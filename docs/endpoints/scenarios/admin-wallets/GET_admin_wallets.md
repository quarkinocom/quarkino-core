---
id: GET /admin/wallets/
auth: admin
feature: wallet
test: test/endpoint/admin/wallets.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "🔴 This GET WRITES — it provisions the customer's default wallet as a side effect, so the list is never empty. Reports the counter-vs-ledger disagreement per row (#943). Carries the feature-gate assertion for all six endpoints."
---

# GET /admin/wallets/ — a customer's wallets, and the one it creates

- **Tier:** 3 · **Auth:** admin (`users.list`) · **Feature:** `wallet`
- **Test:** `test/endpoint/admin/wallets.test.ts`

## 🔴 Reading a customer's wallets is what creates their first one

`provisionWalletsForUser` runs on this admin list, not only on the customer's own `/me/wallets`. So a
customer with no wallet row acquires one by being looked at, and this endpoint never returns an empty
array. Measured: zero rows before the request, one after.

That is how T29.17's _"no user without a wallet"_ is kept true, and it is a deliberate design. It is
still a `GET` with a write side effect, which is worth pinning rather than working around: a caching
layer in front of it, a read-replica route, or a `HEAD` optimisation would each break the invariant
silently, and none of those changes would look like they touched wallets. S2 asserts the row count
before and after so that the day someone makes this endpoint pure, a test says so.

## The feature gate for the whole bundle lives here

Acceptance criterion 4 asks that with the `wallet` flag off _"every endpoint 404s and the admin nav
item is absent"_. All six are asserted together in one scenario rather than one clause per endpoint
document, because the gate is a property of the plugin and testing it six times would be six tests of
one rule. Measured: 404 on all six with the flag off, and the nav item absent.

**404 rather than 403** is the right answer and worth stating: with the feature off the surface does
not exist, and answering "forbidden" would confirm to an unauthorised caller that it otherwise would.

S3 is the half that keeps S1 honest — the same six answer normally once the flag is on. A gate that
404'd everything unconditionally would pass S1 perfectly.

## The drift verdict is per row, and it is asserted here (#943)

S4 asserts the drift report here as well as on the detail read, and the reason is AC2: **a
discrepancy the detail reports and the list hides is worse than one neither reports**, because an
operator scanning a customer's wallets would read a clean list as a clean bill. Both doors go through
`getWalletSummary`, so the verdict cannot be present on one and missing on the other — asserted all
the same, since "they share a function" is exactly what let the wallet history's `total` be wrong on
both doors at once (#855) without anyone noticing.

S4b is the half a shared-function repair does not give you for free: the verdict has to be **per
row**. A comparison computed once for the page, or a flag hoisted to the envelope, would satisfy S4
and mark every wallet on a page drifted because one of them is. Two wallets, one drifted, one sound,
read from the same page.

The decision and the measured cost are written up on `GET /admin/wallets/{id}`.

| #   | Given / When                                                          | Then                                                                                        | Class              |
| --- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------ |
| S1  | two wallets opened for one customer, one for another                  | 200; three rows — the two opened plus the provisioned default — and none of the neighbour's | happy + list       |
| S2  | 🔴 a customer with no wallet row at all                               | 200 with one wallet, and the row now exists — the read provisioned it                       | round-trip         |
| S3  | no `userId`                                                           | 400 naming `userId` — the list is keyed on it                                               | validation         |
| S4  | 🔴 the counter drifted away from the ledger                           | the row carries `drifted`/`driftMinor`, and the detail's verdict is identical — **#943**    | list               |
| S4b | 🔴 two wallets on one page, one drifted and one sound                 | one `drifted: true`, the other `false` — the verdict is per row, not per page               | list               |
| S5  | no cookie; an admin without `users:manage`; a customer                | 401, 403, 403                                                                               | unauth + forbidden |
| S6  | 🔴 the `wallet` feature off: all six endpoints, and the nav (**AC4**) | 404 on every one; `commerce.wallets` absent from the navigation                             | feature-gate       |
| S7  | the flag back on                                                      | the same six answer normally — so S6 is not a gate that refuses everything                  | feature-gate       |

**Not applicable:** `conflict`, `notfound` (an unknown `userId` yields an empty-then-provisioned
list, not a 404), `ownership` (the admin surface is instance-wide), `locale`, `pii`, `ratelimit`.
