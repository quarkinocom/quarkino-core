---
id: GET /me/wallets/{id}/entries/{entryId}
auth: user
feature: wallet
test: test/endpoint/wallet/statement.test.ts
dependsOn:
  - GET /me/wallets/{id}/entries
settings: []
i18n: error messages only
notes: "M80 T80.4. One entry, with the shape the list answers. Two different 404s on purpose: a wallet that is not the caller's is `wallet.not_found`, an entry that is not in the caller's own wallet is `wallet.entry_not_found` (S4)."
---

# GET /me/wallets/{id}/entries/{entryId} — one entry in full

- **Tier:** 2 · **Auth:** user · **Feature:** `wallet`
- **Test:** `test/endpoint/wallet/statement.test.ts`

The entry a person opens from their statement, or quotes to support by its `code`. It answers
exactly what the list answers for the same entry, under `entry`.

## Two 404s, and what each one may say

The path names two things, and either can be wrong.

- The **wallet** is not the caller's, or does not exist: `wallet.not_found`, byte for byte the same
  in both cases. A wallet id is opaque, and a different answer would tell a guesser which ids are
  real.
- The wallet is the caller's and the **entry** is not one of its entries: `wallet.entry_not_found`.
  This one may be told apart, because it says something only about the caller's own wallet. It is
  the answer for an id that never existed and for a real entry of somebody else's wallet alike, so
  the entry id leaks nothing either: the lookup is by wallet **and** id, never by id alone.

**Measured:** looking the entry up by id alone turns S4 red: the stranger reads the other
customer's entry through their own wallet.

| #   | Given / When                                                                   | Then                                                                                                                                                 | Class     |
| --- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| S1  | an entry of the caller's wallet                                                | 200; `entry` with every field the list answers for it                                                                                                | happy     |
| S2  | a second input: a debit a module wrote; then one about an order, at both doors | its `reference`, its `reason`, and the balance it left; `reference.label` is the order's number, the same at `/admin/wallets/{id}/entries/{entryId}` | happy     |
| S3  | an entry id that never existed, in the caller's own wallet                     | 404 `wallet.entry_not_found`                                                                                                                         | notfound  |
| S4  | 🔴 another customer's entry, through their wallet and through mine             | 404 `wallet.not_found`, identical to a wallet that never existed; 404 `wallet.entry_not_found` through mine, and none of its figures in the body     | ownership |
| S5  | no cookie, then a garbage token                                                | 401 both times                                                                                                                                       | unauth    |
| S6  | 🔴 the serialised body, its headers, then the feature off                      | no credential material, no owner id; `cache-control: no-store`; 404 with the feature off                                                             | pii       |

**Not applicable:** `forbidden` (S4 is the refusal), `validation` (the two ids are opaque strings; a
wrong one is S3 or S4), `conflict` and `round-trip` (an idempotent read), `list`, `locale` (error
messages only), `ratelimit` (the `authenticated-read` tier — see `GET_me_wallets.md`). The feature
gate is the last step of S6.
