---
id: PUT /admin/helpdesk/me/status
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/me-status.test.ts
dependsOn:
  - GET /admin/helpdesk/me
settings: []
i18n: n/a
notes: "Declares ONLINE, AWAY or OFFLINE in the acting organisation; ONLINE while present routes the caller's teams."
---

# PUT /admin/helpdesk/me/status — scenarios

- **Auth:** admin; `helpdesk_conversations.process` (`helpdesk:work`), in the organisation `X-Organization` names
- **Test:** `test/endpoint/admin/helpdesk/me-status.test.ts`

Body `{ status: "ONLINE" | "AWAY" | "OFFLINE" }` → `{ agent }`, as `GET /admin/helpdesk/me` (#182 C8, D-011 §5.5). The first declaration creates the caller's agent profile in that organisation; `statusChangedAt` moves only when the status changes. Not audited: a status is the operator's own, and it changes many times a day.

## What it sets off

Becoming `ONLINE` while present (a live heartbeat) asks routing to hand out each of the caller's teams' queues. `ONLINE` again, or `ONLINE` with no heartbeat, routes nothing: the first beat after it does. `AWAY` and `OFFLINE` take the caller out of routing at once; what they already own stays theirs.

## The lenses

- **Operator.** Going `AWAY` does not hand back their conversations: release does that.
- **Super-admin.** 🔒 A status is per organisation (S5).
- **Customer, UX, UI.** Dismissed: the answer is the read.

| #   | Given / When                       | Then                                                        | Class      |
| --- | ---------------------------------- | ----------------------------------------------------------- | ---------- |
| S1  | the first declaration              | 200; the profile created; `GET /admin/helpdesk/me` reads it | round-trip |
| S2  | the same status again; another one | `statusChangedAt` kept; moved                               | happy      |
| S3  | ONLINE while present; ONLINE again | available, the caller's teams routed; nothing routed        | happy      |
| S4  | ONLINE with no heartbeat           | not available; nothing routed                               | happy      |
| S5  | 🔒 declared in one organisation    | the other organisation's status untouched                   | ownership  |
| S6  | an unknown status; none            | 400 `REQUEST_VALIDATION`                                    | validation |
| S7  | no session                         | 401 `UNAUTHORIZED`                                          | unauth     |
| S8  | without `helpdesk:work`            | 403 `FORBIDDEN`; nothing written                            | forbidden  |

**Not applicable.** `notfound`: the caller always exists. `conflict`: a write of one's own status cannot conflict; two at once leave the last. `pii`: as the read. `list`, `locale`, `feature-gate`, `ratelimit`: none of its own.
