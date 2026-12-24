---
id: GET /me/wallets/{id}/entries
auth: user
feature: wallet
test: test/endpoint/wallet/statement.test.ts
dependsOn:
  - GET /me/wallets/
settings: []
i18n: error messages only
notes: "M80 T80.4. The statement by cursor, in the order entries were written (`code`), not the order of their timestamps: S7 is the entry that began early and wrote late. A page size out of bounds is refused, not clamped (T80.7's convention), and the answer says the size it used."
---

# GET /me/wallets/{id}/entries — the statement, by cursor

- **Tier:** 2 · **Auth:** user · **Feature:** `wallet`
- **Test:** `test/endpoint/wallet/statement.test.ts`

`GET /me/wallets/{id}` answers a wallet "with its recent transactions", by page number. A client
that shows a statement and lets a person scroll it needs a list it can keep reading while entries
are written, which a page number cannot give: a new entry moves every row one place down, and page
two then begins with the row page one ended on. This list is read after a position instead
(`docs/api-contract-standards.md` §6): the answer carries `nextCursor`, sent back unchanged.

## The order is the order of writing, and that is not the order of time

An entry's `createdAt` is the time its transaction **began**. A transaction that began early and
wrote late (a long request, an order's workflow) puts its entry in the past of a reader who has
already paged beyond that time, and a list sorted by time would never show it to them.

An entry's `code` is drawn while the wallet's lock is held, so within one wallet the codes are in
the order the entries were written. The list is in that order: a new entry is always the newest, and
a reader paging towards older entries cannot have passed the place where it lands. S7 writes an
entry whose time says it is the oldest in the wallet, and reads it first.

**Measured:** ordering by `createdAt` turns S7 red, and S6 stays green: S6 alone cannot tell the two
orders apart, which is why S7 exists.

## `from` and `to` are instants

`from` is inclusive and `to` is exclusive, so two adjoining ranges share no entry and miss none. A
range is of instants, with their offset: a client that thinks in a local calendar sends the instants
its day begins and ends at. The range narrows by time while the order is by writing; S11 pins the
edges on entries at known instants.

## A reference a person can read

`reference` names the record as the module that wrote the entry named it, a type and an id. An id is
not something a customer was ever shown, so a kind may also say what the record is called: the
shop's three kinds (an order's payment, its refund, cashback) add `label`, the order's number, the
one on the buyer's email and order page. It is looked up when the page is read, once per kind on the
page. A kind that names nothing, and an order that no longer exists, leave `reference` without a
label (S3).

## A kind nobody declared is refused

`kind` is one of the kinds the enabled modules declare (`wallet.ledger.entryKind`), as an entry
answers it or as a module writes it in lower case. One that nobody declares is `400`
`wallet.unknown_kind` rather than an empty page: an empty page would tell a client its spelling was
right and there was nothing to show. A declared kind with no entry here **is** an empty page (S10).

| #   | Given / When                                                                                 | Then                                                                                                                   | Class        |
| --- | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------ |
| S1  | a wallet nothing was written to                                                              | 200; `items` empty, `nextCursor` null, `limit` 20                                                                      | happy        |
| S2  | a second input: three credits                                                                | newest first; every promised field, and the balance each entry left                                                    | happy        |
| S3  | an entry a module wrote with a reference; entries about an order, and one about a gone order | `reference` is `{ type, id }` as the module named it; an order's also has `label`, its number; a gone order's has none | happy        |
| S4  | 🔴 another customer's wallet id, then an id that never existed                               | 404 both, `wallet.not_found`, and the two bodies are **identical**                                                     | ownership    |
| S5  | no cookie, then a garbage token                                                              | 401 both times                                                                                                         | unauth       |
| S6  | 🔴 two entries written between the first page and the second (AC1)                           | the five that were there are each read once, in order; the two new ones lead a fresh read                              | list         |
| S7  | 🔴 an entry written last whose `createdAt` is the oldest                                     | never met below a cursor already issued; first in a fresh read                                                         | list         |
| S8  | `limit=0`, `limit=101`, `page=2`; then `limit=100`                                           | 400 each, naming the field; then 200 with `limit: 100`                                                                 | validation   |
| S9  | 🔴 a garbage cursor, then one signed for another list                                        | 400 `pagination.invalid_cursor` both times                                                                             | validation   |
| S10 | 🔴 `kind` upper case, lower case, declared-but-absent, and unknown                           | narrowed; the same; an empty page; 400 `wallet.unknown_kind`                                                           | list         |
| S11 | `from`, `to`, both, and the instants themselves; then a backwards range                      | `from` inclusive, `to` exclusive; 400 `wallet.invalid_range`; a date that is not one names `from`                      | list         |
| S12 | 🔴 the serialised body, and its headers                                                      | no credential material, no owner id or e-mail; `cache-control: no-store`                                               | pii          |
| S13 | 🔴 the `wallet` feature off                                                                  | 404, and the entries **survive** the toggle                                                                            | feature-gate |

**Not applicable:** `forbidden` (S4 is the refusal: a wallet that is somebody else's is not found),
`notfound` beyond S4 (the wallet is the only thing named), `conflict` and `round-trip` (an
idempotent read; S13 reads the rows back all the same), `locale` (a `kind` is a canonical key, and
the only translated text is an error's message), `ratelimit` (the `authenticated-read` tier — see
`GET_me_wallets.md`).
