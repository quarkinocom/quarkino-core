---
id: GET /admin/helpdesk/me
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/me-get.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "The caller's own desk state in the acting organisation: status, presence, availability, teams."
---

# GET /admin/helpdesk/me — scenarios

- **Auth:** admin; `helpdesk_conversations.view` (`helpdesk:work` or `helpdesk:oversee`), in the organisation `X-Organization` names
- **Test:** `test/endpoint/admin/helpdesk/me-get.test.ts`

→ `{ agent: { userId, organizationId, status, statusChangedAt, displayName, present, lastHeartbeatAt, available, heartbeat: { intervalSeconds, ttlSeconds }, departments: [{ id, key, name, isLead, chat: { limit, limitSource } }], chat: { load, own, limit, limitSource } } }` (#182 C8, D-011 §5.5). What the panel shows in its status switch, and what it needs to keep the caller present: how often to beat (`heartbeat.intervalSeconds`, 30) and how long a beat lasts (`ttlSeconds`, 75).

## What the answer means

`status` is what the operator declared (`ONLINE`, `AWAY`, `OFFLINE`); before any declaration it is `OFFLINE` with `statusChangedAt: null`, and reading creates nothing. `present` is whether a heartbeat is alive in Redis now; it is never stored in the database. `available` is what routing reads: `ONLINE`, present, and holding `helpdesk:work`; an overseer reads their own state too, and is never available. A team that is deactivated is left out of `departments`, as it is out of every reach decision.

**The chat limit** (#183) is routing's (D5's `chatRoomsOf`): the operator's own limit, else the team's, else 3. With no limit of their own it depends on the team, so each of `departments` says its own `chat.limit` and `limitSource` (`own`, `team`, `default`), and `chat` says how many live chats they serve now, their own limit (`own`, null when none) and the limit for a chat with no team. A lead with `helpdesk:configure` sets `own` (`PUT /admin/helpdesk/operators/{userId}/chat-limit`); the operator only reads it.

## The lenses

- **UI.** One call draws the switch, the presence dot and the team chips; the client computes nothing.
- **Super-admin.** 🔒 Status and presence are per organisation: a declaration or a beat in another organisation does not show here (S3).
- **Customer, UX.** Dismissed: the caller's own state.

| #   | Given / When                                    | Then                                                             | Class     |
| --- | ----------------------------------------------- | ---------------------------------------------------------------- | --------- |
| S1  | never declared, never beat                      | 200; `OFFLINE`, absent, unavailable; nothing written             | happy     |
| S2  | ONLINE and present; a lead; one team inactive   | 200; available; `isLead` true; the inactive team left out        | happy     |
| S3  | 🔒 a status and a beat in another organisation  | 200; neither shows here                                          | ownership |
| S4  | the caller's view                               | no secret, no other operator                                     | pii       |
| S5  | no session; a garbage one                       | 401 `UNAUTHORIZED`                                               | unauth    |
| S6  | no helpdesk grant; `helpdesk:oversee` alone     | 403 `FORBIDDEN`; 200, never available                            | forbidden |
| S7  | a team's limit 5, a live chat; then their own 2 | the team's 5 on that team, 3 elsewhere; then 2 everywhere, `own` | happy     |

**Not applicable.** `validation`: no input. `notfound`: the caller always exists. `round-trip`: a read; `PUT /admin/helpdesk/me/status` S1 reads its write back here. `list`: one object. `feature-gate`: the module. `locale`: team names are maps as stored. `ratelimit`: general.
