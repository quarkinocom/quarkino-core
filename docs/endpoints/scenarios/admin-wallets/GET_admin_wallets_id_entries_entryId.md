---
id: GET /admin/wallets/{id}/entries/{entryId}
auth: admin
permission: users.view
feature: wallet
test: test/endpoint/admin/wallet-statement.test.ts
dependsOn:
  - GET /admin/wallets/{id}/entries
settings: []
i18n: error messages only
notes: "M80 T80.4. One entry of any wallet, answered exactly as the customer's door answers it (S1 compares the two bodies)."
---

# GET /admin/wallets/{id}/entries/{entryId} — one entry of any wallet

- **Tier:** 4 · **Auth:** admin · **Permission:** `users.view` · **Feature:** `wallet`
- **Test:** `test/endpoint/admin/wallet-statement.test.ts`

The entry a customer quotes by its `code`, as support opens it. S1 reads one entry through this
door and through the customer's and asserts the two bodies are equal: an operator and a customer
looking at the same entry must not be shown two versions of it.

The path still says which wallet the entry must be in. An entry that exists in another wallet is
`wallet.entry_not_found` here too (S2): the lookup is by wallet and id, so a mistyped wallet id
cannot answer with a stranger's entry and be taken for the right one.

| #   | Given / When                                                        | Then                                                                               | Class     |
| --- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | --------- |
| S1  | a payment in a customer's wallet                                    | 200; the entry with its reference; equal to the customer door's answer for it      | happy     |
| S2  | an unknown wallet; an unknown entry; a real entry of another wallet | 404 `wallet.not_found`; 404 `wallet.entry_not_found`; 404 `wallet.entry_not_found` | notfound  |
| S3  | a guest; an admin without `users:manage`; a customer                | 401; 403; 403                                                                      | forbidden |
| S4  | 🔴 the serialised body, its headers, then the feature off           | no credential material; `cache-control: no-store`; 404 with the feature off        | pii       |

**Not applicable:** `unauth` beyond S3's guest, `ownership` (staff read any wallet; S3 is who may),
`validation` (two opaque ids), `conflict` and `round-trip` (an idempotent read), `list`, `locale`
(error messages only), `ratelimit` (the admin tier's default). The feature gate is the last step
of S4.
