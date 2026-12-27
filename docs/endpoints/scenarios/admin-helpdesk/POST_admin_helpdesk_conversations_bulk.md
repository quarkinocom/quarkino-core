---
id: POST /admin/helpdesk/conversations/bulk
auth: admin
feature: "—"
test: test/endpoint/admin/helpdesk/conversations-bulk.test.ts
dependsOn:
  - GET /admin/helpdesk/conversations
settings: []
i18n: n/a
notes: "One action over up to 100 conversations; one result per id, in order."
---

# POST /admin/helpdesk/conversations/bulk — scenarios

- **Auth:** admin; the handler asks the action's verb (`assign`, `edit` or `moderate`; `x-authorization: target`)
- **Test:** `test/endpoint/admin/helpdesk/conversations-bulk.test.ts`

`{ action, ids, params }` → `{ action, processed, succeeded, failed, results: [{ id, ok, error?, errorKey? }] }` (#182 C5b). Actions: `assign`, `release`, `status`, `priority`, `tag`, `spam`. Each id goes through the same service as its single route, on its own: a refusal of one never undoes another.

## Why not the `bulkActions` slot

The kernel's bulk runner preflights every id's visibility at once and refuses the whole request on one out of scope; the desk wants one result per id. Its context also carries no acting organisation from which an `OperatorScope` could be built. So the desk has its own handler, answering the same result shape.

An id whose move takes it out of the caller's sight is `ok: true`: it was moved (#333).

An id out of scope fails with the same `errorKey` as a missing one (S2), so a bulk is no oracle for another organisation's ids.

| #   | Given / When                                                       | Then                                                              | Class      |
| --- | ------------------------------------------------------------------ | ----------------------------------------------------------------- | ---------- |
| S1  | assign two to a member                                             | 200; both owned; two audit entries                                | round-trip |
| S2  | tag four, one another organisation's and one missing               | 2 ok, 2 failed, in order; the two failures alike                  | ownership  |
| S3  | status over an OPEN and a CLOSED ticket                            | the CLOSED one `helpdesk.invalid_transition`, the other moved     | happy      |
| S4  | the same id twice                                                  | processed once                                                    | conflict   |
| S5  | assign without assign; spam without moderate; oversee alone        | 403; nothing written                                              | forbidden  |
| S6  | status with no `params.status`                                     | 422 `helpdesk.bulk_params_invalid`                                | validation |
| S7  | no ids; 101; an unknown action                                     | 400 `REQUEST_VALIDATION`                                          | validation |
| S8  | no session                                                         | 401 `UNAUTHORIZED`                                                | unauth     |
| S9  | assign to a team the caller is not on; release one of theirs there | each `ok: true`; a second go is `helpdesk.conversation_not_found` | ownership  |

**Not applicable.** `notfound`: per id, in the results (S2). `pii`, `locale`: none. `list`: the request's own outcome, exempted in `list-pagination-contract`. `ratelimit`: capped at 100 ids instead.
