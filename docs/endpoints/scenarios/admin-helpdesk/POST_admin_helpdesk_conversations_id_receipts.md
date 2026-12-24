---
id: POST /admin/helpdesk/conversations/{id}/receipts
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/conversation-receipts.test.ts
dependsOn:
  - GET /admin/helpdesk/conversations/{id}/messages
settings: []
i18n: n/a
notes: "Raises the caller's own readSeq; never lowers it, never past lastSeq. 204. Read back as readSeq and unread."
---

# POST /admin/helpdesk/conversations/{id}/receipts — scenarios

- **Auth:** admin; the handler asks `helpdesk_conversations.view` (`x-authorization: target`), and the conversation must be within the caller's scope
- **Test:** `test/endpoint/admin/helpdesk/conversation-receipts.test.ts`

How far the caller has read (#182 C5a, §6.4): `{ readSeq }` → 204. It writes the caller's own `HelpdeskReadState` (`user:<id>`), counts `delivered` as far, and is read back by the list and the conversation as `readSeq` and `unread`.

## Why the guard is in the handler

§9.1 says "visible": whoever may read the conversation may mark it read, an overseer included. `helpdesk:oversee` grants only read verbs, and `route-permission-shape` refuses a POST declaring one. So the route declares no permission, is listed `target` in `route-authorization.ts`, and the handler asks the read permission before resolving the conversation (S8).

## What can go wrong that a status code does not describe

Two tabs post at once. The write is one statement (`INSERT … ON CONFLICT DO UPDATE … WHERE` the new value is higher), so the higher one stays whatever the order. A `readSeq` past the conversation's last message is held at `lastSeq`: a client cannot have read what was not written, and a later message must still count as unread.

| #   | Given / When                                          | Then                                                                      | Class      |
| --- | ----------------------------------------------------- | ------------------------------------------------------------------------- | ---------- |
| S1  | `readSeq: 3` of five                                  | 204; the row holds 3 and 3; the conversation and the list say `unread: 2` | round-trip |
| S2  | 3, then 1, then 999                                   | 3 stays; then 4, the last seq                                             | round-trip |
| S3  | a colleague on the same conversation                  | their state untouched; their `unread` is the whole thread                 | ownership  |
| S4  | no `readSeq`; `readSeq: -1`                           | 400 `REQUEST_VALIDATION` on `readSeq`                                     | validation |
| S5  | another team's, another organisation's, a missing one | 404 `NOT_FOUND`; no read state written                                    | notfound   |
| S6  | `leads`: an agent and the unrouted conversation       | 404                                                                       | ownership  |
| S7  | no session, no body                                   | 401 `UNAUTHORIZED`, no `details.fields`                                   | unauth     |
| S8  | `helpdesk:reports` only, on one assigned to them      | 403 `FORBIDDEN`; nothing written                                          | forbidden  |

**Not applicable.** `conflict`: a receipt is idempotent and only rises. `pii`, `locale`: no body answered. `list`: none. `feature-gate`: held by the list's S11. `ratelimit`: not limited here; the design's "receipts 1 per second" is the widget's, and refusing an operator's receipt would lose the highest one of a burst. Reported to the helpdesk session.
