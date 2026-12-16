---
id: POST /me/cases/{id}/submit
auth: user
feature: "—"
test: test/endpoint/cases/cases.test.ts
dependsOn:
  - PATCH /me/cases/{id}
settings:
  - "case type config: transitions"
i18n: n/a
notes: "🔴 A second submission must not re-notify — the customer and the ops desk both hear about it."
---

# POST /me/cases/{id}/submit — scenarios

- **Auth:** user
- **Depends on:** `PATCH /me/cases/{id}`
- **Test:** `test/endpoint/cases/cases.test.ts`

## One transition, four effects

A submission advances the status **to whatever the type's `transitions` say**, stamps
`submittedAt`, appends a `submitted` event carrying both the old and the new status, and notifies
twice — the customer and the ops desk. AC 2 asks for the round-trip of the status change _and_ the
configured notification, so the scenario asserts all four rather than the 200.

The next status is read from the config, not from a constant. A test written against a literal
`"submitted"` would keep passing on the day the config lookup was replaced by an enum.

## 🔴 A second submission is rejected, and the emphasis is on "rather than re-firing it"

That is the wording of the criterion and it is the sharp half. A one-way transition that re-notified
would mail the customer and the ops desk again about a case nothing happened to — and on an ops desk
that is how a queue learns to ignore its own alerts.

S2 clears the notification mock **after** the first submission, so the assertion is that the second
call fired nothing at all, and checks that no second `submitted` event was written and that
`submittedAt` did not move.

## The submit re-validates, so an incomplete draft cannot slip through

The create validates, and so does every edit — but a case can also be written by something other
than those two paths, and the submit is the last gate before a case becomes an officer's problem.
S3 opens a case directly through the repository, bypassing the create's validation, and expects the
submit to refuse it and to stamp nothing.

| #   | Given / When                                                | Then                                                                                                   | Class      |
| --- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------- |
| S1  | 🔴 the owner submits a complete draft (AC 2)                | 200; status **from the config**, `submittedAt` stamped, a `submitted` event, `case.submitted` notified | round-trip |
| S2  | 🔴 the same case, submitted again (AC 2)                    | 409; **nothing re-notified**, no second event, `submittedAt` unmoved                                   | conflict   |
| S3  | a **different** input: an incomplete draft written directly | 422; `submittedAt` still null                                                                          | validation |
| S4  | 🔴 a stranger submits it (AC 3)                             | 404; still unsubmitted; nothing notified                                                               | ownership  |
| S5  | an id nobody has                                            | 404 in the standard envelope                                                                           | notfound   |
| S6  | no credentials                                              | 401                                                                                                    | unauth     |

**Not applicable:** `validation` in the request sense (no body; the id is a path parameter — S3 is
the domain validation), `forbidden` (ownership is a 404), `feature-gate`, `locale`, `list`,
`pii` (the same summary DTO as the create), `ratelimit` (app default; a case can only be submitted
once, which is a stronger bound than a limiter).
