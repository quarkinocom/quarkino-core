---
id: GET /me/inbox
auth: user
feature: "—"
test: test/endpoint/account/inbox.test.ts
dependsOn:
  - POST /auth/otp/verify
settings: []
i18n: rows are written in the recipient's locale by notify()
notes: "Scoped by userId in the QUERY, not filtered after it. No route parameter names a person."
---

# GET /me/inbox — scenarios

- **Tier:** 2 · **Auth:** user
- **Depends on:** a session (`POST /auth/otp/verify`)
- **Test:** `test/endpoint/account/inbox.test.ts`

## The design decision worth testing, not just reading

**There is no route parameter naming a person, deliberately** — the route file says so — and every
read is scoped by `userId` **in the query** rather than filtered after it. The difference is the
failure mode: a filter somebody forgets returns other people's notifications; a `where` somebody
forgets returns nothing. One of those is a breach and the other is a bug report.

That makes `ownership` the load-bearing class here, and it can only be asserted with **two real
accounts**. A test with one user proves the endpoint returns rows, which is not the claim.

## The two filters, and why `group` is a prefix

`unread=true` is the bell icon's own filter. `group` matches an event-key **prefix** (`order`,
`case`, `auth`) rather than an enumerated list, because the event registry grows every milestone and
a list here would be a second registry going stale the first time somebody adds an event without
reading this file. The pattern is enforced in two places — `^[a-z][a-z0-9_]*$` in the query schema
(400) and again in the service (`notification.inbox_group_invalid`, 400) — so a malformed group is
refused before it reaches a `LIKE`.

| #   | Given / When                                    | Then                                                                           | Class      |
| --- | ----------------------------------------------- | ------------------------------------------------------------------------------ | ---------- |
| S1  | three notifications, one already read           | 200; all three, newest first, each with `kind`, `title`, `body`, `readAt`      | happy      |
| S2  | `?unread=true`                                  | only the unread rows; `total` counts the filtered set, not the inbox           | list       |
| S3  | `?group=order` over `order.*` and `case.*` rows | only the `order.` prefixed kinds — a prefix match, not an equality             | list       |
| S4  | `?page=2&pageSize=1` over three rows            | one row, `total: 3`, `page` and `pageSize` echoed                              | list       |
| S5  | an account with no notifications at all         | 200 `{ notifications: [], total: 0 }` — the first-run state, not an error      | list       |
| S6  | 🔴 user B reads while user A has notifications  | B sees **only B's**, and A's rows appear nowhere in the body — two real actors | ownership  |
| S7  | `?group=Order.` (uppercase, with a dot)         | 400 — refused by the schema pattern before any query runs                      | validation |
| S8  | no cookie, then a garbage token                 | 401 both times                                                                 | unauth     |

`data` is what the event lists as `inboxData`, and nothing it did not have. A restock
(`kind: "inventory.back_in_stock"`) holds `shopUrl`, `productId` and `path`; the last two are absent for a
product that not every visitor may open.

**Not applicable:** `round-trip` (read-only), `forbidden` (there is no capability to lack — the
session IS the authorisation), `conflict`, `notfound` (no id in the path), `feature-gate` (unflagged),
`pii` (the rows are the caller's own by construction; S6 is the assertion that matters),
`ratelimit` (the app default applies; the route sets none of its own).
