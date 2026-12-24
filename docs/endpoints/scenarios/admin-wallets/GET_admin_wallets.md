---
id: GET /admin/wallets/
auth: admin
feature: wallet
test: test/endpoint/admin/wallets.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "One person's wallets with `userId`, everybody's without it. Reading opens no wallet (F-536). Reports the counter-vs-ledger disagreement per row (#943). Carries the feature-gate assertion for all six endpoints."
---

# GET /admin/wallets/ — a customer's wallets, or everybody's

- **Tier:** 3 · **Auth:** admin (`users.list`) · **Feature:** `wallet`
- **Test:** `test/endpoint/admin/wallets.test.ts`

## With `userId`, and without it

With `userId` the list is one person's wallets. Without it, every wallet of the instance (#222), each
with `userId` and `user`, the name the back office gives the owner. `users.list` is the gate of both.

🔴 A wallet is the instance's money, not one organisation's, so everybody's wallets are for an operator
who speaks for the instance: acting in the root organisation, or holding the permission with
`:all_orgs`. Anyone else is 403 `wallet.instance_only` before a row is read. The form with `userId` is
as it was: no organisation narrows it. The figures of a page are read in two statements however many rows it has.

A staff read opens nobody's wallet (F-536): a customer who never had one has an empty list. The
customer's own `GET /me/wallets` still opens the default one.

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

| #   | Given / When                                                                              | Then                                                                                                                  | Class                 |
| --- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | --------------------- |
| S1  | two wallets opened for one customer, one for another                                      | 200; the two opened, and none of the neighbour's                                                                      | happy + list          |
| S2  | 🔴 a customer with no wallet row at all                                                   | 200 with none, and still no row: a staff read opens no wallet (F-536)                                                 | round-trip            |
| S3  | no `userId`; two people with wallets and one without                                      | 200; every wallet, each with `userId` and `user`, its figures the detail's; nobody's wallet is opened (#222)          | list + round-trip     |
| S4  | 🔴 the counter drifted away from the ledger                                               | the row carries `drifted`/`driftMinor`, and the detail's verdict is identical — **#943**                              | list                  |
| S4b | 🔴 two wallets on one page, one drifted and one sound                                     | one `drifted: true`, the other `false` — the verdict is per row, not per page                                         | list                  |
| S5  | no cookie; an admin without `users:manage`; a customer                                    | 401, 403, 403                                                                                                         | unauth + forbidden    |
| S6  | 🔴 the `wallet` feature off: all six endpoints, and the nav (**AC4**)                     | 404 on every one; `commerce.wallets` absent from the navigation                                                       | feature-gate          |
| S7  | the flag back on                                                                          | the same six answer normally — so S6 is not a gate that refuses everything                                            | feature-gate          |
| S8  | 🔴 no `userId`: one organisation's operator, a holder with `:all_orgs`, the root operator | 403 `wallet.instance_only` with no wallet in the body; 200; 200. With `userId` the first is answered as before (#222) | ownership + forbidden |

**Not applicable:** `conflict`, `notfound` (an unknown `userId` is an empty
list, not a 404), `locale`, `pii`, `ratelimit`.
