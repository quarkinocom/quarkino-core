---
id: PUT /admin/helpdesk/operators/{userId}/chat-limit
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/operator-chat-limit.test.ts
dependsOn:
  - GET /admin/helpdesk/operators
  - GET /admin/helpdesk/me
settings: []
i18n: n/a
notes: "An operator's own chat limit in the organisation, set by a lead with helpdesk:configure; null takes the team's for routing and a claim, none for a transfer."
---

# PUT /admin/helpdesk/operators/{userId}/chat-limit — scenarios

- **Auth:** admin; `helpdesk_settings.edit` (`helpdesk:configure`), in the organisation `X-Organization` names
- **Test:** `test/endpoint/admin/helpdesk/operator-chat-limit.test.ts`

`{ maxConcurrentChats: 1..100 | null }` → `{ chatLimit: { userId, maxConcurrentChats, updatedAt } }` (#183). Routing has read `HelpdeskAgentProfile.maxConcurrentChats` first since D5 (`capacity.ts`: the operator's own, else the team's, else 3), and a transfer has refused an operator at it since D6, but nothing set it. This does.

## Which right, and why

The design gives every concurrency setting to `helpdesk:configure`: the organisation's "Default concurrency per operator" (`livechat-product.md` §7.2, "Organisation (`helpdesk:configure`)") and the team's "concurrency override" (§7.4, "Department (`helpdesk:configure`)"), and the operator's own profile is "read-only for capacity" (`ticketing-technical.md` §5.3). Nothing in the design gives it to `helpdesk:assign`, which is about who owns a conversation. So the guard is `helpdesk_settings.edit`, the team settings' own permission, and no capability or migration is new. The stock `support_lead` role (`work`, `assign`, `oversee`, `moderate`, `reports`, as D-011 §3 and `architecture.md` §8.1 give it) cannot set it: a lead who should is given `helpdesk:configure` as well (S7).

## What can go wrong that a status does not say

- **Another organisation's operator.** The target is resolved as a request of theirs acting here would be (`operatorScopeIn`): no active membership here, or no `helpdesk:work` here, is the same 404 `helpdesk.operator_not_found` as an id nobody has. A lead of one seller learns nothing of another's people, and B's limit is untouched (S9). One person in two organisations has a limit per organisation (S10).
- **Null is not 0.** Null removes their own limit, so routing and a claim take the team's, else 3; `/me` then says `team` or `default` (S2). A transfer reads only an operator's own limit (D6's `canTakeChat`), so with null a transfer to them is refused for no limit at all: the split between D5 and D6, recorded, not changed here. 0 is a 400: an operator who should take no chat declares `AWAY`.
- **The limit is what the claim counts.** S3 proves it end to end: at the limit, a claim is 409 `helpdesk.over_capacity` with `{ load, capacity }`; raised, the claim is taken.

A change is audited, `helpdesk.operator.chat_limit_updated`, with `from` and `to`; the same value again writes no entry (S4). A change asks routing to pass over the operator's teams, since what waits may now be theirs; a manual team's pass does nothing. A profile the write creates is `OFFLINE`, as a missing one reads.

## The lenses

- **Operator.** Who did it is in the audit log; it is undone by setting it back. The list it is set from is the picker (`GET /admin/helpdesk/operators`, `chat.limit` and `limitSource`), which asks `helpdesk:work`: a configurer without it has no list of operators to set it from (recorded, not changed).
- **Super-admin.** 🔒 Per organisation: S9, S10.
- **UI.** The answer is the stored value; the effective one per team is on the operator's `/me` and on the picker's row.
- **Customer, UX.** Dismissed: an operator setting, no customer data.

| #   | Given / When                                                                   | Then                                                                                       | Class      |
| --- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ | ---------- |
| S1  | a lead sets 5 for an operator with no profile                                  | 200; stored, OFFLINE profile; `/me` says own 5; audited `from: null, to: 5`; routing asked | round-trip |
| S2  | 2, then null, on a team whose limit is 4                                       | 200; null stored; `/me` says the team's 4 on the team, 3 elsewhere; two audit entries      | round-trip |
| S3  | 🔴 1, serving one, a queued chat claimed; then 2                               | 409 `helpdesk.over_capacity` `{ load: 1, capacity: 1 }`; then the claim is 200             | round-trip |
| S4  | the same value again                                                           | 200; no second audit entry, no routing                                                     | conflict   |
| S5  | 0, 101, 2.5, "3", missing, an extra field; a malformed id                      | 400 `REQUEST_VALIDATION` naming the field; nothing stored                                  | validation |
| S6  | no session; a garbage one                                                      | 401 `UNAUTHORIZED`, no field errors                                                        | unauth     |
| S7  | the operator for themselves; a stock `support_lead`'s grants                   | 403 `FORBIDDEN`; nothing stored                                                            | forbidden  |
| S8  | an id nobody has; a member without `helpdesk:work`                             | 404 `helpdesk.operator_not_found`; no profile made                                         | notfound   |
| S9  | 🔒 a lead of A, an operator of B                                               | 404 `helpdesk.operator_not_found`; B's limit untouched, nothing audited                    | ownership  |
| S10 | 🔒 one person in A and B, set in A                                             | A's alone; B's `/me` says the default                                                      | ownership  |
| S11 | 🔴 2 on a team whose limit is 1, serving one; then null; a queued chat claimed | 409 `helpdesk.over_capacity` `{ load: 1, capacity: 1 }`: the team's limit holds            | round-trip |

**Not applicable.** `list`: one row. `feature-gate`: the module, no feature (a chat limit is read whether or not `helpdesk_chat` is on). `locale`: a number. `pii`: the answer names the id only. `ratelimit`: the general admin limit.
