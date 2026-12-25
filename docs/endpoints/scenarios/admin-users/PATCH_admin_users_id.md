---
id: PATCH /admin/users/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/admin-users.test.ts
dependsOn:
  - POST /admin/users/
settings: []
i18n: n/a
notes: "An email in the body is REFUSED, not quietly dropped — the row is what proves which of the two happened."
---

# PATCH /admin/users/{id} — scenarios

- **Tier:** 4 · **Auth:** admin (`users.edit` ← `users:manage`) · **p95:** 100 ms over 2,000 accounts
- **Test:** `test/endpoint/admin/admin-users.test.ts`

## 🔴 The email is refused rather than ignored

`updateProfileBodySchema` is `additionalProperties: false`, and its own header says why: the email is
account identity, so changing it re-opens verification and it has a dedicated endpoint.

A profile PATCH that accepted the field and silently dropped it would leave an operator believing they
had moved somebody's address — and the difference between "refused" and "ignored" is invisible in the
status code alone. S2 asserts the 400 **and** reads the row back, because only the row can tell the
two apart.

## The p95 is the one to watch

100 ms at the tier-4 good threshold, on a dataset of 2,000 accounts, against 46 ms for the read of the
same record. The write path does more than the read — validation, the update, an audit row — and it is
the slowest endpoint in this bundle. Recorded rather than acted on: it passes, and a target met
exactly is a fact a later change should be measured against rather than a defect.

## Every change leaves a row

`user.update`, against the operator who made it, with the account as the target. This is the pattern
the whole controller follows — seven distinct actions across the writes — and it is the precedent
#814 measures the export against.

## 🔴 The phone of somebody who outranks you (M81 review A1)

A number is a way in wherever sign-in by phone is switched on, so moving an operator's number is the
email takeover (`PATCH /admin/users/{id}/email`) by another column. A request that CHANGES the phone
of an account holding a role (sets another number, or clears it) is refused with 403
`role.cannot_act_on_role_at_or_above_your_level` unless the caller outranks every role the account holds;
nothing of the request is written, the other fields included. A request that leaves the number out,
or repeats the one stored, compares no rank: correcting a senior's name is what `users.edit` is for.
An account holding no role, and the operator's own, are as before. The cases are in
`test/endpoint/admin/admin-users-privileged.test.ts`.

## A new number waits for its code, and the person is told — F-069, F-068, #252

`phoneVerifiedAt` is the proof that the person holds the number, and an operator typing a new one proves
nothing about it. So a new number is not written (#252): it opens the same pending change the person's
own does, the code goes to the new number, and only when the person enters it are `phone` and
`phoneVerifiedAt` written together. Until then the old number keeps its place and its mark (S1b), and the
pending one counts for no sign-in, step-up or message. The answer carries `pendingPhone`. The email and
the old number are told at once (`account.phone_change_started_by_support`) and `user.phone_change` is
audited with `{ from, to, pending: true }`. A phone cleared is written at once, told by
`account.phone_changed_by_support` and audited `{ from, to: null }` (S1c). A seventh change of one
account's number within an hour answers 429 `RATE_LIMITED` with `account.phone_changed_too_often` (S1d).
No gateway that reaches the number refuses the whole edit (422
`account.phone_verification_unavailable`). The pending flow, its confirmation, the feed and the refusals
are in `test/endpoint/admin/user-phone-by-support.test.ts`; a lost phone is
`POST /admin/users/{id}/phone-override`.

| #     | Given / When                                                                                            | Then                                                                                                                                    | Class              |
| ----- | ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| S1    | a name, a locale and a consent flag                                                                     | 200; persisted, reads back, and `user.update` names the operator                                                                        | happy + round-trip |
| S1b   | 🔴 an operator sends the stored number back, then a new one (**F-069**, **#252**)                       | 200; the repeated number keeps its mark; the new one is pending, the old number and its mark stay                                       | round-trip         |
| S1c   | 🔴 the phone is cleared (**F-068**)                                                                     | written at once; the person is mailed (`account.phone_changed_by_support`) and `user.phone_change` is audited with `{ from, to: null }` | round-trip         |
| S1d   | 🔴 a seventh change of one account's number within an hour (**F-068**)                                  | 429 `RATE_LIMITED`, `account.phone_changed_too_often`; the pending number is as the sixth left it                                       | ratelimit          |
| S2    | 🔴 an `email` in the body                                                                               | 400 naming `email`, and the stored address is **unchanged**                                                                             | validation         |
| S3    | an unknown id, then an erased one                                                                       | 404 both times; nothing is written                                                                                                      | notfound           |
| S4    | an admin without `users:manage`, then no session                                                        | 403 then 401, and the record survives both                                                                                              | unauth + forbidden |
| A1-P1 | 🔴 a junior moving, then clearing, a senior's number; then the same junior correcting the senior's name | 403 `role.cannot_act_on_role_at_or_above_your_level` twice, nothing written; then 200                                                   | forbidden + happy  |
| A1-P2 | a senior on a junior's number; the junior on a customer's, and on their own                             | 200 each time, persisted                                                                                                                | happy + round-trip |

**Not applicable:** `conflict` (the phone-uniqueness 409 is
`test/integration/admin-users.test.ts`'s), `ownership`, `list`, `locale` (the panel's own language
does not change this body), `feature-gate`, `pii` (covered on the read).
