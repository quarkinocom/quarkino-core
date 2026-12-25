---
id: POST /admin/helpdesk/conversations/{id}/claim
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/conversation-claim.test.ts
dependsOn:
  - GET /admin/helpdesk/conversations/{id}
settings: []
i18n: n/a
notes: "Take an unassigned conversation, or pick up a waiting chat within the chat limit; a lost claim is 409 helpdesk.already_claimed, a full one 409 helpdesk.over_capacity."
---

# POST /admin/helpdesk/conversations/{id}/claim — scenarios

- **Auth:** admin; `helpdesk_conversations.process` (`helpdesk:work`), within the caller's scope
- **Test:** `test/endpoint/admin/helpdesk/conversation-claim.test.ts`

→ `{ conversation, ticket, session }`, as the read (#182 C5b, D-011 §9.1). Through the assignment service: the row is locked, the precondition read under the lock, and the write is conditional on the assignee it read. The move is an internal assignment event, `agent_acted` on the ticket, and a `helpdesk.conversation.claimed` entry.

## What can go wrong that a status code does not describe

Two operators claim at once. The row lock serialises them, and the update is conditional on the assignee read under it, so exactly one wins and the other is 409 `helpdesk.already_claimed`: one owner, one event (S9, proved by a rendezvous that holds both claims at the lock, not by a delay). A claim by the owner is a no-op: no event, no audit.

A waiting live chat (#183 D5) is the manual pickup: in the same transaction its session goes ACTIVE with the caller as its agent (`acceptedAt` the first time). The caller must have room: their ACTIVE chats in the organisation are counted under a per-operator lock against their limit (their profile's `maxConcurrentChats`, else the team's, else 3), so two pickups by one operator at once count each other; at the limit it is 409 `helpdesk.over_capacity` with `details: { load, capacity }`, and nothing is written (S12; the race is proved in `test/integration/helpdesk-chat-routing.test.ts`).

| #   | Given / When                                                          | Then                                              | Class      |
| --- | --------------------------------------------------------------------- | ------------------------------------------------- | ---------- |
| S1  | an unassigned conversation of the caller's team                       | 200; owned; the detail says so; an event; audited | round-trip |
| S2  | a NEW ticket                                                          | OPEN: an operator acted on it                     | happy      |
| S3  | the owner claims again                                                | 200; nothing more written                         | conflict   |
| S4  | somebody owns it                                                      | 409 `helpdesk.already_claimed`; nothing written   | conflict   |
| S5  | a closed conversation                                                 | 409 `helpdesk.closed_read_only`                   | conflict   |
| S6  | another team's, another organisation's, a missing one                 | 404; nothing written                              | notfound   |
| S7  | `helpdesk:work@own`; an agent under `leads` on an unrouted one        | 404                                               | ownership  |
| S8  | oversee alone; `oversee@all_orgs` with work on another organisation's | 403; 403 `cross_organization_write`               | forbidden  |
| S9  | two claims at once                                                    | one 200, one 409; one owner, one event            | conflict   |
| S10 | no session                                                            | 401 `UNAUTHORIZED`                                | unauth     |
| S11 | a waiting chat                                                        | 200; its session ACTIVE, served by the caller     | round-trip |
| S12 | a chat, the caller at their chat limit                                | 409 `helpdesk.over_capacity`; nothing written     | conflict   |

**Not applicable.** `validation`: no body. `pii`, `locale`, `list`, `ratelimit`: as the read; none of its own.
