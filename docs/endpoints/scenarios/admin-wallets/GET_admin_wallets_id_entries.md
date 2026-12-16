---
id: GET /admin/wallets/{id}/entries
auth: admin
permission: users.view
feature: wallet
test: test/endpoint/admin/wallet-statement.test.ts
dependsOn: [POST /admin/wallets/]
settings: []
i18n: error messages only
notes: "M80 T80.4. The customer's statement read, for any wallet. Both doors call one service and answer one schema, so this file holds what differs (who may read, that no owner is asked for); the read itself is held at `GET /me/wallets/{id}/entries`."
---

# GET /admin/wallets/{id}/entries — any wallet's statement

- **Tier:** 4 · **Auth:** admin · **Permission:** `users.view` · **Feature:** `wallet`
- **Test:** `test/endpoint/admin/wallet-statement.test.ts`

What an operator reads when a customer asks about an entry: the same list, with the same fields and
the same filters, as the customer sees. That is the point of it, so the read is not written twice:
both doors call one service (`src/services/wallet/wallet-statement.service.ts`) and answer with one
set of schemas, and the service is told only who is reading. A field added to one door is added to
both, and a filter cannot come to mean two things. The routes and their handlers are written out at
each door, because the rules that read the tree read them by name.

What differs is who may open a wallet. Here it is any wallet, behind `users.view`, the grant that
reads the wallet itself; and a customer is refused at this door even for their own wallet (S6),
because the door is the staff's and their own is `/me/wallets`.

The order (by `code`, the order of writing), the cursor, the edges of `from` and `to`, and the
refusal of an undeclared `kind` are documented and held at
`docs/endpoints/scenarios/wallet/GET_me_wallets_id_entries.md`. S2 and S3 here show the same
behaviour arrives through this door.

| #   | Given / When                                              | Then                                                                                | Class        |
| --- | --------------------------------------------------------- | ----------------------------------------------------------------------------------- | ------------ |
| S1  | a customer's wallet with a credit, a payment and a refund | 200; newest first, with kind, direction, balance left and reference; no owner check | happy        |
| S2  | `limit=2` then its cursor; `kind`; a range                | two then one, `nextCursor` null at the end; the filters narrow as at the other door | list         |
| S3  | `limit=101`; an undeclared `kind`; a garbage cursor       | 400 naming `limit`; 400 `wallet.unknown_kind`; 400 `pagination.invalid_cursor`      | validation   |
| S4  | a wallet id that never existed                            | 404 `wallet.not_found`                                                              | notfound     |
| S5  | a guest; an admin without `users:manage`; a customer      | 401; 403; 403                                                                       | forbidden    |
| S6  | 🔴 the wallet's own customer, at this door                | 403: their door is `/me/wallets`                                                    | ownership    |
| S7  | 🔴 the serialised body and its headers                    | no credential material; `cache-control: no-store`                                   | pii          |
| S8  | 🔴 the `wallet` feature off                               | 404                                                                                 | feature-gate |

**Not applicable:** `unauth` beyond S5's guest, `conflict` and `round-trip` (an idempotent read),
`locale` (error messages only), `ratelimit` (the admin tier's default).
