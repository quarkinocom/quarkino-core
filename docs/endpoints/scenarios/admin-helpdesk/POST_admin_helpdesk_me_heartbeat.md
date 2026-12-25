---
id: POST /admin/helpdesk/me/heartbeat
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/me-heartbeat.test.ts
dependsOn:
  - GET /admin/helpdesk/me
settings: []
i18n: n/a
notes: "Keeps the caller present for 75 s, in Redis only; one beat per 10 s."
---

# POST /admin/helpdesk/me/heartbeat — scenarios

- **Auth:** admin; `helpdesk_conversations.process` (`helpdesk:work`), in the organisation `X-Organization` names
- **Test:** `test/endpoint/admin/helpdesk/me-heartbeat.test.ts`

→ 204 (#182 C8, D-011 §5.5). Sets `hd:presence:<organisation>:<user>` in Redis with a 75 s life; never writes the database. The panel beats every 30 s (`GET /admin/helpdesk/me` says so), so one lost beat, or a background tab whose timer the browser throttles to about one a minute, does not make the operator absent.

## What it sets off

The beat that makes the caller present again (no live key before it), while they are `ONLINE`, asks routing to hand out each of their teams' queues: `helpdesk.route` on the `helpdesk` queue, one job per team. A beat that only extends a live key routes nothing, and neither does one while `AWAY` or `OFFLINE`.

## The lenses

- **Operator.** A closed tab stops beating; 75 s later the operator is absent and routing passes them over. Nothing needs to be cleaned up.
- **Super-admin.** 🔒 Presence is per organisation (S4).
- **UI.** A 429 carries `Retry-After`; the client waits and beats again.
- **Customer, UX.** Dismissed.

| #   | Given / When                                | Then                                                                     | Class      |
| --- | ------------------------------------------- | ------------------------------------------------------------------------ | ---------- |
| S1  | a beat                                      | 204; present at once; the key lives 75 s; nothing in the database        | round-trip |
| S2  | the first beat while ONLINE; one while AWAY | each of the caller's teams routed; nothing routed                        | happy      |
| S3  | a second beat within 10 s                   | 429 `helpdesk.heartbeat_too_frequent` with `Retry-After`; nothing routed | ratelimit  |
| S4  | 🔒 a beat in one organisation               | present there only                                                       | ownership  |
| S5  | no session                                  | 401 `UNAUTHORIZED`                                                       | unauth     |
| S6  | without `helpdesk:work`                     | 403 `FORBIDDEN`                                                          | forbidden  |

**Not applicable.** `validation`: no body. `notfound`: the caller always exists. `conflict`: a beat cannot conflict. `pii`: no body answered. `list`, `locale`, `feature-gate`: none.
