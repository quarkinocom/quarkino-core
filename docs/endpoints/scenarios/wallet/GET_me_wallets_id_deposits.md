---
id: GET /me/wallets/{id}/deposits
auth: user
feature: wallet
test: test/endpoint/wallet/deposit-history.test.ts
dependsOn:
  - GET /me/wallets/
  - POST /me/wallets/{id}/deposits
settings: []
i18n: error messages only
notes: "M81 T81.10. A purchase history by cursor. 🔴 Half of what it shows is not the wallet's: the payment's tracking code, its status and an operator's refusal are asked of whoever took the payment (`wallet.deposit.payments`), once a page; S10 reads the same rows where nobody answers."
---

# GET /me/wallets/{id}/deposits — what a person bought, newest first

- **Auth:** user · **Feature:** `wallet`
- **Test:** `test/endpoint/wallet/deposit-history.test.ts`

Until 2.0.0 a deposit could be started and confirmed and never read: a client that wanted to show
"your purchases" kept its own list of the ids it had been answered. This is the list. Every deposit
opened for the wallet, with the state it ended in (`PENDING`, `PAID`, `FAILED`, `CANCELLED`,
`SUPERSEDED`, `REVERSED`), what is credited and in which currency, what was paid and in which, the
product by the key and the title it had, how it is paid for, and when.

## Two amounts, and the product as it was

`amountMinor` in `currencyCode` is the credit; `priceMinor` in `priceCurrencyCode` is what the buyer
pays, which for a product is its price in a currency of its own and for a free amount is the amount
itself. Both were recorded when the deposit was opened, and so were the product's key and title:
S11 renames the product and reprices it afterwards, and the history still says what was bought, at
what price. A history that read the product's row would rewrite every past purchase on the day an
operator renamed it.

## 🔴 The payment is somebody else's row

`paidBy` is a store (`{ kind: "store", providerKey }`) or a payment method
(`{ kind: "method", key, label }`). `payment` is the latest payment's tracking code and its own
status, which says more than the deposit's: `CLAIMED` is a receipt waiting to be read, and a deposit
has no word for that. `rejectReason` is what an operator told the payer when refusing it.

None of the three is the wallet's to know. The wallet does not depend on the payments module, so it
asks through `wallet.deposit.payments`: one question for the page, answered by deposit id. Where no
module answers (an instance without payments), a deposit still shows what the wallet itself holds:
the method's key, which the deposit keeps, with `label: null`, and `payment: null`. S10 opens the
deposits in a full instance and reads the same rows in one without payments.

`rejectReason` is only ever a person's word. S14 (on the detail) fails a payment with no reason and
reads `null`: a gateway's own failure is not shown as a refusal.

## The order, and the tie

Newest first by `createdAt`, then `id`: a total order, so a cursor names a position and not an
instant. The fixture dates the four deposits out of the order they were made in, and two at one
instant, because ids ascend with creation and a list sorted by id alone would agree with the right
one on an untouched fixture. S2 pages one a page across the tie; S3 opens a fifth deposit between
two pages and reads no row twice.

| #   | Given / When                                                          | Then                                                                                         | Class        |
| --- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------ |
| S1  | 🔴 a paid, a pending, a refused and a reversed deposit (AC1)          | 200; the four, newest first, each with its state, both amounts, product, `paidBy`, `payment` | happy        |
| S2  | 🔴 `limit=1`, followed to the end, across two deposits at one instant | each deposit once, in the order of the whole list                                            | list         |
| S3  | 🔴 a deposit opened between page one and page two                     | page two holds exactly the rest; nothing repeated                                            | list         |
| S4  | `status` = each of four states; `CANCELLED`; then `paid`              | the one deposit in that state; an empty page; 400 naming `status`                            | list         |
| S5  | a second input: a wallet nothing was deposited into                   | 200; `items` empty, `nextCursor` null, `limit` 20                                            | happy        |
| S6  | 🔴 another person's wallet, then an id that never existed (AC2)       | 404 both, `wallet.not_found`, and the two bodies are **identical**                           | ownership    |
| S7  | 🔴 an edited cursor                                                   | 400 `pagination.invalid_cursor`                                                              | validation   |
| S8  | `limit=101`; an undeclared query                                      | 400 each                                                                                     | validation   |
| S9  | no cookie; then the `wallet` feature off                              | 401; 404                                                                                     | unauth       |
| S10 | 🔴 the same rows, read in an instance without the payments module     | 200; `paidBy.key` from the deposit, `label: null`, `payment: null`, `rejectReason: null`     | feature-gate |
| S11 | 🔴 the product renamed and repriced after the purchase                | `product` and `priceMinor` are what they were when the deposit was opened                    | happy        |
| S12 | the serialised body of S1                                             | no owner id, no e-mail, no credential material; `cache-control: no-store`                    | pii          |

**Not applicable:** `forbidden` (S6 is the refusal: a wallet that is somebody else's is not found),
`notfound` beyond S6, `conflict` and `round-trip` (a read), `locale` (the product's title is the one
it had in the instance's default language when it was bought; the only translated text is an
error's message), `ratelimit` (the `authenticated-read` tier, see `GET_me_wallets.md`).
