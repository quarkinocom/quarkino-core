---
id: POST /me/wallets/{id}/transfers
auth: user
feature: wallet
test: test/endpoint/wallet/transfers.test.ts
dependsOn:
  - GET /me/wallets/
settings:
  - wallet_conversion_fee_percent
i18n: n/a
notes: "🔴 The assertion is the LEDGER, not the response or the balances. Both wallets are owner-checked — checking only the source would let a customer PUSH credit into a stranger's wallet."
---

# POST /me/wallets/{id}/transfers — scenarios

- **Auth:** user · **Feature:** `wallet`
- **Test:** `test/endpoint/wallet/transfers.test.ts`

## 🔴 Value conservation can only be checked in the ledger

A transfer's whole promise is that what leaves one wallet arrives in the other and nothing is
created. A response body cannot show that — it reports what the endpoint believes. Neither can the
two balances on their own: `balanceMinor` is **materialised**, so a bug that updated both balances
consistently while writing one ledger leg would satisfy a balance check and leave the audit trail
lying.

So S1 sums the signed `WalletLedgerEntry` rows and asserts **zero**, then asserts there are exactly
two legs, one DEBIT and one CREDIT, of equal amount. The bundle's acceptance criterion says to assert
against the rows rather than the response, and it is right to.

**Measured:** making the arriving leg one minor unit short turns S1 and S2 red. A one-penny leak on a
money endpoint is exactly the size of bug that survives a balance-only assertion.

## 🔴 Both ends are owner-checked, and the second one is the easy thing to miss

`transferBetweenWalletsForCustomer` puts **both** wallets through the same
`requireUsableOwnWallet(userId, …)`, so a foreign destination gets the same 404 as a foreign source.

S3 and S4 are separate scenarios because they are different attacks. A foreign **source** is a
customer draining somebody else's store credit into their own wallet. A foreign **destination** is a
customer pushing their own credit into a stranger's — the same hole pointing the other way, and the
one that an owner-scoped _read_ never covers, because nothing is being read. A codebase that checked
only the source would pass every ownership test written against the GET endpoints.

## Overdraw is asserted, not skipped — the issue's AC 4 is stale

#588's acceptance criterion 4 says to skip any overdraw scenario if #119 (BUG-WALLET-02) is still
open. **It is closed**, and the fix is in the code rather than only in the label:
`wallet.repository.ts` takes `pg_advisory_xact_lock(hashtext('wallet:<id>'))` per wallet and asserts
the materialised `balanceMinor` against `ledgerSettledSum` before writing. So S6 asserts the refusal
properly.

This correction is written down rather than merely made, because an instruction to **skip** is the
only kind that leaves no trace when it goes stale. A stale instruction to assert something fails
loudly the moment it is wrong; a skipped scenario linked to a closed issue reads as diligence for
ever and tests nothing.

## Cross-currency is a different endpoint wearing the same URL

A same-currency move conserves value. A cross-currency move converts at a snapshotted rate and
charges a conversion fee, so it deliberately does **not** conserve — the fee is revenue. The
arithmetic of that (the rate recorded on both legs, the fee on top of the principal) is held by
`test/integration/wallet-transfer.test.ts` and is not restated here.

What S7 owns is the endpoint contract: with no `ExchangeRate` row the move is **refused**, not
converted at 1:1. Inventing a rate is the dangerous default, because it is silently plausible.

## A repeat with one `Idempotency-Key` is one transfer (M80 T80.8)

A phone that never saw the answer sends the request again, and without a key that is a second
transfer. The route opts in to `Idempotency-Key`: the header is optional, and with it the repeat is
answered from the stored first answer and the handler does not run.

S11 asserts the ledger and not the two responses, for the reason S1 does: a replayed body over a
second pair of legs would look the same on the wire. S13 is the consequence a client has to know
about: a refusal is stored like any other answer, so trying again after a top-up needs a new key.
The mechanism itself (two requests overlapping, another person's key, a 5xx, retention) is held by
`test/integration/idempotency-key.test.ts`.

| #   | Given / When                                         | Then                                                                              | Class              |
| --- | ---------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------ |
| S1  | 🔴 20 000 between two same-currency wallets of mine  | 201; balances 30 000 / 20 000; **ledger legs sum to zero**; one DEBIT, one CREDIT | happy + round-trip |
| S2  | a second input — moving the whole balance            | 201; source lands on 0, never negative; legs still sum to zero                    | happy + round-trip |
| S3  | 🔴 a source wallet that is not mine                  | 404; **nothing moved** from it                                                    | ownership          |
| S4  | 🔴 a destination wallet that is not mine             | 404; nothing left my wallet — the push direction, not the pull                    | ownership          |
| S5  | the same wallet as source and destination            | 422; balance untouched                                                            | conflict           |
| S6  | 🔴 one minor unit more than the balance              | 409; the balance stays non-negative; no legs written                              | conflict           |
| S7  | a cross-currency move with no rate configured        | 422 — refused rather than converted at an invented rate                           | conflict           |
| S8  | amount 0; no `toWalletId`; a stray `fee`             | 400 each; nothing moved                                                           | validation         |
| S9  | no cookie, then a garbage token                      | 401 both; nothing moved                                                           | unauth             |
| S10 | 🔴 the `wallet` feature off                          | 404; nothing moved and no legs written                                            | feature-gate       |
| S11 | 🔴 the same request twice with one `Idempotency-Key` | 201 twice, the second marked `Idempotent-Replayed: true`; **one pair of legs**    | idempotency        |
| S12 | the same key with another amount                     | 422 `idempotency.key_reused`; nothing more moved                                  | idempotency        |
| S13 | a refused attempt repeated after funds arrive        | the same 409, replayed; a new key is a new attempt and succeeds                   | idempotency        |

**Not applicable:** `forbidden` (S3/S4 are the refusals), `notfound` in the plain sense (an unknown
wallet id is indistinguishable from a foreign one, by design — S3), `list`, `locale`, `pii` (no user
object in the body), `ratelimit` (the `authenticated-write` tier).

**A note on S8's stray `fee`.** It is refused by `additionalProperties: false`. That matters more
here than it reads: a customer who could name the fee could set it to zero on a conversion.
