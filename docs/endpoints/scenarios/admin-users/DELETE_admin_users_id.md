---
id: DELETE /admin/users/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/admin-users.test.ts
dependsOn:
  - POST /admin/users/
settings: []
i18n: n/a
notes: "A live session held from before the erasure stops working — a scrubbed row with a working cookie would be an erasure in the database and not in the product."
perf:
  notBenchable: "the account is a tombstone after the first request, so every other one takes the 404 path — the harness's 99%-2xx floor refuses the record"
---

# DELETE /admin/users/{id} — scenarios

- **Tier:** 4 · **Auth:** admin (`users.destroy` ← `users:manage`)
- **Test:** `test/endpoint/admin/admin-users.test.ts`

## What is tested elsewhere, and is not repeated here

`test/endpoint/admin/user-erasure.test.ts` is the subject-matter file for what the erasure **removes**
— every scrubbed column, every emptied model, and every model it deliberately retains — and its
assertions are derived from `personal-data.ts` at test time rather than written as a list. That
design is the point of it: a model added to the map and not wired into the erasure fails there without
anybody writing a new case.

Duplicating any of that here would create two tests of one rule, which disagree the day the rule
changes. What this document covers is the half an operator sees.

## 🔴 The half an operator sees (issue AC 1)

Afterwards: is the person gone, and can they still get in?

S1 holds a session from **before** the erasure and asserts it stops working. That is the assertion
that matters, because a scrubbed row with a live cookie would be an erasure in the database and not in
the product. The row itself becomes a tombstone — `status: DISABLED`, `deletedAt` set, every naming
column null, and `email` replaced with `deleted+<id>@deleted.invalid` so the retained records that
point at it still have something to render.

Sabotage-verified by removing the `status: "DISABLED"` from the soft-delete write: S1 goes red on the
session, which is how the assertion is known to be measuring the door rather than the columns.

The financial half of AC 1 — that placed orders survive intact — is the map's `retain` classification,
asserted over the whole map by `user-erasure.test.ts`'s "does not touch a model the map retains".

## Erasing yourself is a 409, and not a courtesy

The erasure disables the row it runs on, so an operator who ran it on their own account would be
locked out mid-action with nothing left to undo it.

## 🔴 Somebody who outranks you (#1418, M81 review A1)

Erasing an operator ends their access for good: deactivation with no way back. It compared nothing
but `users.destroy`, so with two owners a support operator could erase one of them. An account that
holds a role is now erased only by an operator who outranks **every** role it holds, strictly, by
the live grants (the rule of `POST /admin/users/{id}/deactivate`); otherwise 403
`role.cannot_act_on_role_at_or_above_your_level` and nothing of the account is removed, the stored data exports
included (the rule stands before they are purged).

The operator's own account is 409 before rank is read, and the last holder of the instance grant is
409 to an operator who outranks them, both as before. The `delete` bulk action of `users` runs the
same service: the row fails with that key as its `errorKey` and the rest of the batch goes on. The
cases are in `test/endpoint/admin/admin-users-privileged.test.ts`.

## The stored data copies go after the erasure, not before — F-172

The erasure removes the person's stored data-copy files, and it used to do so first. A refused erasure
(the last administrator, for one) had then already destroyed a file whose `READY` row said it was
there. The files are now removed only after the erasure has succeeded; a refused one leaves the file and
its row untouched. `test/endpoint/admin/user-erasure.test.ts`, describe "a refused erasure leaves the
stored data export where it was (F-172)".

| #     | Given / When                                                                                        | Then                                                                                                                      | Class                  |
| ----- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| S1    | 🔴 a customer holding a live session                                                                | 204; the session 401s, and the row is a tombstone with a replaced email                                                   | happy + round-trip     |
| S2    | the same account twice, then an id nobody has                                                       | 404 both times — never a second 204                                                                                       | notfound               |
| S3    | the operator's own account                                                                          | 409, and their account stays ACTIVE                                                                                       | conflict               |
| S4    | the audit row left behind                                                                           | exactly one `user.delete`, naming the operator and the account                                                            | round-trip             |
| S5    | an admin without `users:manage`, then no session                                                    | 403 then 401, and the account survives both                                                                               | unauth + forbidden     |
| S6    | 🔴 the last administrator, holding a `READY` data export, is erased through the service (**F-172**) | refused; the stored file and its `READY` row are still there (`user-erasure.test.ts`, not this file)                      | conflict               |
| A1-D1 | 🔴 a junior (40) on a senior (80), both holding `users.destroy`                                     | 403 `role.cannot_act_on_role_at_or_above_your_level`; the row, the sessions and the grants are as they were, no audit row | forbidden              |
| A1-D2 | a super-admin on the developer, on a peer; a junior on a demoted senior                             | 403 with the same key, three times                                                                                        | forbidden              |
| A1-D3 | a senior on a junior, a junior on a customer, the developer on a senior                             | 204 each time, and the row is a tombstone                                                                                 | happy + round-trip     |
| A1-D4 | a senior on their own account; a senior on the only holder of `instance:manage`, ranked below them  | 409 `user.no_self_delete`; 409 `user.last_instance_admin`                                                                 | conflict               |
| A1-D5 | 🔴 the bulk action: a customer, a senior, a customer, run by the junior                             | the senior's row fails with `errorKey` = the same key; the two others are erased                                          | forbidden + round-trip |
| A1-D6 | the same batch run by the developer                                                                 | all three rows succeed                                                                                                    | happy                  |
| A1-D7 | the system taking back an account a recipe made                                                     | erased: the system is not an operator and holds no rank                                                                   | happy                  |

**Not applicable:** `validation` (the id is the only input and it is a path parameter), `ownership`,
`list`, `locale`, `feature-gate`, `ratelimit`, `pii` (there is no body).
