---
id: POST /admin/wallets/{id}/status
auth: admin
feature: wallet
test: test/endpoint/admin/wallets.test.ts
dependsOn: [POST /admin/wallets/]
settings: []
i18n: error messages only
notes: "AC2 holds and was covered NOWHERE — `wallet-checkout.test.ts` has no frozen scenario at all. Proved here by driving a real POST /checkout in both states."
---

# POST /admin/wallets/{id}/status — withholding spending without taking the money

- **Tier:** 3 · **Auth:** admin (`users.create`) · **Feature:** `wallet`
- **Test:** `test/endpoint/admin/wallets.test.ts`

## AC2 holds, and this is where it is proved

The criterion asks that a frozen wallet _"refuses spending at checkout while remaining readable, and
reactivating restores it — **proved through the checkout path**."_

The mechanism exists and is documented on `resolveCheckoutWallet`: an explicitly requested frozen
wallet is refused with `wallet.frozen`, and an implicitly chosen one is skipped by a
`status === "ACTIVE"` filter so the order simply goes on card. But **no test exercised it.**
`wallet-checkout.test.ts` covers partial and full coverage, concurrency, refunds, cashback and
currency mismatch, and contains no frozen scenario. So S2 drives a real `POST /checkout` in both
states rather than asserting the resolver, which is what the criterion asked for and what nothing
else did:

|                                         | `walletAppliedCents`               |
| --------------------------------------- | ---------------------------------- |
| frozen, 60000 available, a 50000 basket | **0**, order created, card charged |
| reactivated, same basket                | **50000**                          |

Two things S2 asserts beyond the figures. The order still **succeeds** while the wallet is frozen — a
freeze must not fail a customer's checkout, only decline a tender. And the balance is **still 60000**
afterwards: refusing to spend money is not the same as taking it, and a freeze that zeroed the figure
would read to a customer as a confiscation.

## Readable while frozen

S1 asserts the wallet still answers 200 on the detail read and keeps its balance. Freezing withholds
spending, not visibility — an operator investigating a wallet is the person most likely to have just
frozen it.

## Reactivation is the half that is easy to leave untested

A one-way freeze would pass any test that only checked the freeze. S2 asserts the round trip in one
scenario for that reason: the second checkout is the assertion, not a teardown.

| #   | Given / When                                                          | Then                                                                                  | Class                 |
| --- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------- |
| S1  | freeze, then reactivate, reading between                              | 200 each; the balance is untouched and the wallet stays readable throughout (**AC2**) | happy + round-trip    |
| S2  | 🔴 a real checkout with the wallet frozen, then reactivated (**AC2**) | 0 applied and the order still succeeds on card; then 50000 applied                    | round-trip            |
| S3  | `status: "MELTED"`; then an unknown wallet id                         | 400 naming `status`; then 404                                                         | validation + notfound |
| S4  | no cookie; an admin without `users:manage`; a customer                | 401, 403, 403 — and the wallet still `ACTIVE`                                         | unauth + forbidden    |

**Not applicable:** `conflict`, `list`, `ownership`, `locale`, `pii`, `ratelimit`. `feature-gate` is
asserted for all six together.
