---
id: POST /admin/wallets/backfill
auth: admin
feature: wallet
test: test/endpoint/admin/wallets.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "AC3 holds — idempotent, asserted over the ROWS rather than over the response. A one-off that will in practice be run twice by someone unsure whether it worked."
---

# POST /admin/wallets/backfill — the one-off that has to survive being run twice

- **Tier:** 3 · **Auth:** admin (`users.create`) · **Feature:** `wallet`
- **Test:** `test/endpoint/admin/wallets.test.ts`

## Idempotence asserted on the rows, not the reply

Acceptance criterion 3 asks that _"running it twice provisions no duplicate wallets, **asserted over
the rows**"_, and the wording is doing real work. A backfill that reported `created: 0` on the second
run while inserting duplicates would satisfy any assertion made on the response. Measured over
`prisma.wallet.count()`:

```
wallets: before 0, after the first run 3, after the second 3
```

S1 also asserts the **first** run actually created something. Without that, a backfill that did nothing
at all would pass an idempotence test perfectly — the classic shape of a guard that is green because
the thing it guards never happens.

## One default each, which is the invariant behind the count

The count alone would not catch a run that gave one user two wallets and another none. S2 asserts per
user that exactly one wallet is marked default, which is the property the feature actually needs:
`resolveCheckoutWallet` picks the default first, so a user with two would get an arbitrary one and a
user with none would silently fall to card.

| #   | Given / When                                           | Then                                                                | Class              |
| --- | ------------------------------------------------------ | ------------------------------------------------------------------- | ------------------ |
| S1  | 🔴 two users, then two runs (**AC3**)                  | the first creates; the second creates nothing — counted on the rows | happy + round-trip |
| S2  | the same, per user                                     | exactly one default wallet each, never two and never none           | round-trip         |
| S3  | no cookie; an admin without `users:manage`; a customer | 401, 403, 403 — and the wallet count unchanged                      | unauth + forbidden |

**Not applicable:** `validation` (no input), `conflict`, `notfound`, `list`, `ownership`, `locale`,
`pii`, `ratelimit`. `feature-gate` is asserted for all six together.
