---
id: GET /me/wallets/
auth: user
feature: wallet
test: test/endpoint/wallet/wallets.test.ts
dependsOn:
  - POST /auth/otp/verify
settings: []
i18n: per-locale
notes: "🔴 Two different 404s on this surface — the feature being off, and the wallet being somebody else's. A fixture that forgets to enable the feature yields a green ownership test that proves nothing."
---

# GET /me/wallets/ — scenarios

- **Auth:** user · **Feature:** `wallet` (ships `defaultEnabled: false`)
- **Test:** `test/endpoint/wallet/wallets.test.ts`

## 🔴 The trap this whole area sets

The `wallet` feature is **off by default**, so the entire surface 404s when the module is not
installed — and a wallet belonging to somebody else **also** 404s. Same status code, opposite
reasons.

That means a fixture which forgets to enable the feature produces an ownership test that passes for
the wrong reason and would keep passing if the owner check were deleted. Every fixture in this file
enables `wallet` explicitly, and the feature-off case is its own scenario (S9) so the two assertions
are never the same assertion.

## Wallets are provisioned by READING

There is no create endpoint for a customer. `listWalletsForCustomer` calls `provisionWalletsForUser`
before it lists, so a customer who has never had a wallet is given their default one by looking. S1
asserts the row appears, not just that the response mentions one: a response listing a wallet nothing
persisted is a balance that vanishes on the next request.

The gate has a side effect worth pinning for the same reason. While the module is off nothing is
provisioned at all (S9) — a wallet minted during a period when the feature was disabled would outlive
the toggle and appear from nowhere when it was switched back on.

## Three numbers, a storefront spends the third, and the fourth says whether to trust the first

`balanceMinor` is the materialised figure on the row; `settledMinor` is what the ledger says;
`availableMinor` is settled minus held. With nothing held all three agree, and S2 asserts that
agreement rather than one of them — it is the agreement that makes a later divergence meaningful, and
a wallet whose materialised balance had drifted from its ledger is the failure this shape exists to
make visible.

**Since #943 the divergence is named rather than left to be noticed.** Every row also carries
`drifted` and `driftMinor`, computed where both operands are (`summariseWallet`) so no reader can
publish the two numbers without the verdict. This list already paid the per-row recompute — a
`groupBy` and an `aggregate` for every wallet on the page — so the comparison itself costs nothing
beyond the subtraction. The decision and its measured cost are on `GET /admin/wallets/{id}`; the
customer-door reasoning, and the assertion, are on `GET /me/wallets/{id}` (S12).

## The owner id does not travel

`toDto` deliberately does not carry `ownerUserId`. The customer knows who they are, and an owner id
on the wire is a handle for somebody else's row. S7 asserts it by substring over the whole body
rather than key by key, because the risk is a nested object nobody re-checked.

## What a wallet is called (#243)

The wallet the system opens is stored with the title `Store credit` and the purpose `store_credit`,
and was served so in every language. `toDto` now asks `walletTitle(wallet, locale)`: a wallet still
carrying that stored title and a purpose with a catalogue key is called by
`wallet.title.store_credit` in the request's language, and an operator's override of that sentence
renames every such wallet at once. A wallet an operator opened with a title of their own keeps it,
in every language: the system cannot know that `Gift balance` is a translation of anything. The row
is not rewritten, so wallets made before read the same way. The same title reaches every wallet
answer the wallet endpoints give, `/me` and `/admin` alike; a person's data export keeps the stored
title, as it keeps every stored value. S10–S12 are in `test/endpoint/wallet/wallet-title.test.ts`
(its S1–S3).

## What the lenses claimed

The **UI lens** asked for the currency's symbol and minor unit alongside the balance, so a client can
render `€120,00` without a second call. It gets `currencyCode` only. Dismissed as out of scope for a
QA bundle — it is a contract addition, not a defect, and the cart's money block already carries the
full currency object for the surface that needs it. Recorded so the next reader does not re-derive it.

The **super-admin lens** asked whether a disabled `wallet` feature leaves existing wallets reachable
by any other route. It does not: `/admin/wallets` is gated on the same flag and the nav item declares
`feature: "wallet"`. Checked rather than assumed, because the cart lane found a route gated on the
wrong flag name (#839).

| #   | Given / When                                                   | Then                                                                  | Class              |
| --- | -------------------------------------------------------------- | --------------------------------------------------------------------- | ------------------ |
| S1  | a customer who has never had a wallet                          | 200; one default EUR wallet at zero, and the ROW exists owned by them | happy + round-trip |
| S2  | a second input — a wallet carrying 25 000                      | balance, settled and available all agree; the row agrees too          | happy + round-trip |
| S3  | 🔴 two customers, one wallet each                              | each list holds exactly its own; `total` is 1, not 2                  | ownership          |
| S4  | no cookie, then a garbage token                                | 401 both times                                                        | unauth             |
| S5  | `page=0`, `pageSize=0`, `pageSize=100000`                      | 400 each, naming the field — bounds are refused, not silently clamped | list               |
| S6  | a page beyond the end                                          | 200, empty, and the REAL total so a pager can recover                 | list               |
| S7  | 🔴 the serialised body                                         | no credential material, no `ownerUserId`, no user id anywhere         | pii                |
| S8  | any read                                                       | `cache-control: no-store`                                             | happy              |
| S9  | 🔴 the `wallet` feature off                                    | 404, **and nothing provisioned** — the gate runs before the handler   | feature-gate       |
| S10 | 🔴 a wallet the system opened, read in Persian, then English   | `اعتبار فروشگاهی`, then `Store credit`; the row is unchanged          | locale             |
| S11 | an override of `wallet.title.store_credit` in English          | the wallet is called by it                                            | locale             |
| S12 | a wallet an operator opened as `Gift balance`, read in Persian | `Gift balance`                                                        | locale             |

**Not applicable:** `validation` beyond the pagination bounds (no body; the querystring is the list
contract's), `forbidden` (the session is the authorisation and S3 is the ownership refusal),
`notfound` (no id in the path — that is the detail endpoint), `conflict` (idempotent read), `ratelimit` (the `authenticated-read` tier,
100/minute keyed by actor; not asserted by exhausting it, because the limiter's state is not reset
between tests the way the database is).

**Measured.** Deleting the owner check in `getWalletForCustomer` turns the detail endpoint's S3 red
and leaves this file's S3 green — the two are different code paths and the list's isolation comes
from `listWalletsForUserPage` being scoped by user id, not from that check.
