---
id: GET /admin/wallet/deposits/count
auth: admin
feature: wallet
test: test/endpoint/admin/wallet-deposits.test.ts
dependsOn:
  - POST /me/wallets/{id}/deposits
settings: []
i18n: n/a
notes: "The number behind the cursor list, with the same filters and one `where`. For an operator who speaks for the instance."
---

# GET /admin/wallet/deposits/count — how many deposits the list's filters match

- **Auth:** admin (`wallet_deposits.list`) · **Feature:** `wallet`
- **Test:** `test/endpoint/admin/wallet-deposits.test.ts`

`GET /admin/wallet/deposits/` pages by cursor, and a list that does has no total here
(`test/endpoint/_meta/cursor-convention.ts`): a feed that counted on every page would read the whole
table each time. A screen that shows "128 deposits" asks once, here, with the same `status`, `userId`,
`productKey`, `method`, `from` and `to`. Both build their condition in one function
(`depositWhere`), so the number and the rows cannot disagree. The permission is the list's.

🔴 The number is the whole instance's, and a wallet is the instance's money, so it is for an operator who
speaks for the instance: acting in the root organisation, or holding the permission with `:all_orgs`.
Anyone else is 403 `wallet.instance_only`, with any filter. The list itself does not ask this yet.

| #   | Given / When                                                                                            | Then                                                             | Class                 |
| --- | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | --------------------- |
| S1  | 🔴 no filter, each filter, two together, one that matches nobody                                        | 200; `count` is the number of rows the list answers for the same | happy + list          |
| S2  | a backwards range; `limit`                                                                              | 400 each                                                         | validation            |
| S3  | no session; `payments:review` alone                                                                     | 401; 403                                                         | unauth + forbidden    |
| S4  | 🔴 one organisation's operator, with and without `userId`; a holder with `:all_orgs`; the root operator | 403 `wallet.instance_only`, no number in the body; 200; 200      | ownership + forbidden |

**Not applicable:** `notfound` (nobody's deposits are 0), `conflict` and `round-trip` (a read),
`locale`, `pii`, `ratelimit`.
