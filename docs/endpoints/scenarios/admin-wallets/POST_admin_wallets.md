---
id: POST /admin/wallets/
auth: admin
feature: wallet
test: test/endpoint/admin/wallets.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "Opens a NAMED wallet beside the automatic default — a gift-card or bonus purse. Gated on `users.create`, the same capability as the adjustment that fills it."
---

# POST /admin/wallets/ — opening a second purse

- **Tier:** 3 · **Auth:** admin (`users.create`) · **Feature:** `wallet`
- **Test:** `test/endpoint/admin/wallets.test.ts`

## A named wallet is not the default one

Every customer gets a default wallet provisioned automatically — by the backfill, by their own first
read, or by an admin listing them. This endpoint opens an _additional_ named one: a bonus purse, a
gift card, a goodwill balance kept separate from the rest. `code` is its stable handle and is unique
per owner.

That matters at checkout: `resolveCheckoutWallet` picks the customer's **default** wallet in the order
currency unless one is named explicitly. So a wallet opened here is not spent by default, and money
credited into it is not automatically available to the customer at checkout. Worth knowing before
using this endpoint to make good on a complaint.

## Zero on arrival

S1 asserts `balanceMinor: 0` on the new row. Opening a wallet and funding it are two acts with the
same capability but different audit rows, and a create that quietly accepted an opening balance would
be an adjustment without the adjustment's record.

| #   | Given / When                                                         | Then                                                         | Class              |
| --- | -------------------------------------------------------------------- | ------------------------------------------------------------ | ------------------ |
| S1  | `{ ownerUserId, currencyCode: "EUR", title, code }`                  | 201; the row exists, `ACTIVE`, with a zero balance           | happy + round-trip |
| S2  | no `ownerUserId`; no `currencyCode`; an empty `title`; a stray field | 400 each, naming the field; no row written by any of them    | validation         |
| S3  | any successful create                                                | one audit row: `wallet.create`, the acting admin, the wallet | round-trip         |
| S4  | no cookie; an admin without `users:manage`; a customer               | 401, 403, 403 — and no row written                           | unauth + forbidden |

**Not applicable:** `conflict` (the per-owner `code` uniqueness is a repository constraint the API
never reaches with a generated code), `notfound`, `list`, `ownership`, `locale`, `pii`, `ratelimit`.
`feature-gate` is asserted for all six together.
