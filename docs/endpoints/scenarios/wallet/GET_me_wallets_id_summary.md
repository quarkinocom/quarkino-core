---
id: GET /me/wallets/{id}/summary
auth: user
feature: wallet
test: test/endpoint/wallet/statement.test.ts
dependsOn:
  - GET /me/wallets/{id}/entries
settings: []
i18n: error messages only
notes: "M80 T80.4. What a range of the statement adds up to, summed by the database. S3 holds it to the list: per kind, the count and the total are those of the entries `…/entries` answers for the same `from`, `to` and `kind`."
---

# GET /me/wallets/{id}/summary — what a range adds up to

- **Tier:** 2 · **Auth:** user · **Feature:** `wallet`
- **Test:** `test/endpoint/wallet/statement.test.ts`

"How much did I spend this month" is a question about every entry of a range, and a client that
answers it by adding up the pages it has read is right only until the next entry is written between
two of them. So the server adds it up: per kind and direction, the number of entries and their
total; and the settled balance before the range and after it.

## It is the list's own range

`from` is inclusive and `to` exclusive, the instants the list takes
(`GET_me_wallets_id_entries.md`). The two reads narrow by the same predicate, and S3 asserts the
consequence rather than the code: for each kind the summary names, the list asked for that range
and that kind returns exactly `count` entries whose amounts add up to `totalMinor`.

`openingMinor` is the sum of everything before `from` (0 where there is no `from`), `closingMinor`
the sum of everything before `to` (the whole ledger where there is no `to`), so
`closingMinor − openingMinor` is the range's credits less its debits. With neither bound the
closing balance is the wallet's.

A kind appears once per direction it was written in: an adjustment that was credited and debited
in the range is two rows. There is no `kind` filter here: the answer already is by kind.

| #   | Given / When                                                  | Then                                                                                        | Class      |
| --- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ---------- |
| S1  | a wallet nothing was written to                               | 200; `kinds` empty, opening and closing 0, `from` and `to` null                             | happy      |
| S2  | a second input: six entries of four kinds, no range           | one row per kind and direction; opening 0; closing equals the wallet's balance              | happy      |
| S3  | 🔴 a range of three days (AC3)                                | its kinds only; the balance on either side; and the list, kind by kind, adds up to the same | round-trip |
| S4  | a backwards range; a date that is not one; a `kind` parameter | 400 `wallet.invalid_range`; 400 naming `to`; 400 (the parameter does not exist)             | validation |
| S5  | 🔴 another customer's wallet id, then one that never existed  | 404 both, and the two bodies are **identical**                                              | ownership  |
| S6  | no cookie, then a garbage token                               | 401 both times                                                                              | unauth     |
| S7  | 🔴 the serialised body, its headers, then the feature off     | no credential material, no owner id; `cache-control: no-store`; 404 with the feature off    | pii        |

**Not applicable:** `forbidden` (S5 is the refusal), `notfound` beyond S5, `conflict` (an idempotent
read), `list` (one answer, not a page), `locale` (error messages only), `ratelimit` (the
`authenticated-read` tier — see `GET_me_wallets.md`). The feature gate is the last step of S7.
