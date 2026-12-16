---
id: GET /admin/wallets/{id}/summary
auth: admin
permission: users.view
feature: wallet
test: test/endpoint/admin/wallet-statement.test.ts
dependsOn:
  - GET /admin/wallets/{id}/entries
settings: []
i18n: error messages only
notes: "M80 T80.4. What a range of any wallet adds up to, answered exactly as the customer's door answers it (S2 compares the two bodies)."
---

# GET /admin/wallets/{id}/summary — what a range of any wallet adds up to

- **Tier:** 4 · **Auth:** admin · **Permission:** `users.view` · **Feature:** `wallet`
- **Test:** `test/endpoint/admin/wallet-statement.test.ts`

The totals a customer sees for a period, as an operator sees them: per kind and direction, the
count and the total, summed by the database, with the settled balance before the range and after
it. What the figures mean, and that they are the list's own range, is at
`docs/endpoints/scenarios/wallet/GET_me_wallets_id_summary.md`.

S2 reads one range through this door and through the customer's and asserts the bodies are equal.
A dispute about "what my statement says" is only answerable if both parties are reading one number.

| #   | Given / When                                                 | Then                                                                                  | Class      |
| --- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------- | ---------- |
| S1  | a customer's wallet with a credit, a payment and a refund    | 200; one row per kind and direction; opening 0; closing equals the wallet's balance   | happy      |
| S2  | a second input: one day of it                                | that day's kind only; the balance on either side; equal to the customer door's answer | round-trip |
| S3  | a backwards range; a date that is not one; an unknown wallet | 400 `wallet.invalid_range`; 400 naming `from`; 404                                    | validation |
| S4  | a guest; an admin without `users:manage`; a customer         | 401; 403; 403                                                                         | forbidden  |
| S5  | 🔴 the serialised body, its headers, then the feature off    | no credential material; `cache-control: no-store`; 404 with the feature off           | pii        |

**Not applicable:** `unauth` beyond S4's guest, `ownership` (staff read any wallet; S4 is who may),
`notfound` beyond S3, `conflict` (an idempotent read), `list` (one answer, not a page), `locale`
(error messages only), `ratelimit` (the admin tier's default). The feature gate is the last step
of S5.
