---
id: POST /me/helpdesk/tickets/{id}/solve
auth: user
feature: helpdesk_tickets
test: test/endpoint/helpdesk/requester-tickets.test.ts
dependsOn:
  - POST /me/helpdesk/tickets
settings: []
i18n: n/a
notes: "The requester marks their ticket solved through C4's requester_solved."
---

# POST /me/helpdesk/tickets/{id}/solve — scenarios

- **Auth:** user
- **Feature:** `helpdesk_tickets`
- **Test:** `test/endpoint/helpdesk/requester-tickets.test.ts`

## The requester's own "solved"

Always allowed on a ticket that is not closed; no setting gates it. A solved ticket solved again
answers the same, with the same `solvedAt`. The conversation's `isOpen` is not written here: C4
owns that recompute, and a writer here alone would make a requester-solved ticket read-only to
operators while an operator-solved one is not.

| #   | Given / When               | Then                         | Class      |
| --- | -------------------------- | ---------------------------- | ---------- |
| S1  | an open ticket             | 200 `solved` with `solvedAt` | happy      |
| S2  | solved again               | 200; the same `solvedAt`     | round-trip |
| S3  | a closed ticket            | 409                          | conflict   |
| S4  | another requester's ticket | 404; its status left NEW     | ownership  |
| S5  | no session                 | 401                          | unauth     |

**Not applicable:** `validation` (no body), `forbidden`, `list`, `locale`, `ratelimit` (app default).
