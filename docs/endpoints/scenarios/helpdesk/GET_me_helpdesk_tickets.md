---
id: GET /me/helpdesk/tickets
auth: user
feature: helpdesk_tickets
test: test/endpoint/helpdesk/requester-tickets.test.ts
dependsOn:
  - POST /me/helpdesk/tickets
settings: []
i18n: n/a
notes: "A person's own tickets in every organisation; nobody else's."
---

# GET /me/helpdesk/tickets — scenarios

- **Auth:** user
- **Feature:** `helpdesk_tickets`
- **Test:** `test/endpoint/helpdesk/requester-tickets.test.ts`

## Whose list this is

The caller's tickets, read by their own id in **every** organisation that holds one (D-011 §8.4):
there is no acting organisation on `/me`, and a person's ticket with another shop is still theirs.
Each row says which organisation it is with (`organization.key`, `.name`), so a client can group
them. The status is what a requester is told: `open`, `awaiting_reply`, `solved`, `closed`. ON_HOLD
is the team's business and reads as `open`; the priority is not shown.

| #   | Given / When                                                    | Then                                                                     | Class        |
| --- | --------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------ |
| S1  | two tickets of mine and one of somebody else's                  | 200; `total` 2, both mine, newest activity first, with `page`/`pageSize` | happy        |
| S2  | a ticket with the root and one about an order with another shop | both listed, each naming its organisation                                | happy        |
| S3  | `?status=solved` after solving one                              | only the solved one                                                      | list         |
| S4  | `?limit=5`, or `?status=on_hold`                                | 400 `REQUEST_VALIDATION`                                                 | validation   |
| S5  | another requester's tickets exist                               | never in my list                                                         | ownership    |
| S6  | no session                                                      | 401                                                                      | unauth       |
| S7  | `helpdesk_tickets` off                                          | 404                                                                      | feature-gate |
| S8  | any list                                                        | no address, operator field or token; `private, no-store`                 | pii          |

**Not applicable:** `forbidden` (any signed-in person has their own list), `notfound` (no id), `round-trip`/`conflict` (read-only), `locale` (no translatable content), `ratelimit` (app default).
