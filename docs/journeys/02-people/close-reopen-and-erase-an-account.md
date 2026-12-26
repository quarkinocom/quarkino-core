# Close, reopen and erase an account

Three acts on somebody's whole account. Closing stops the person at their next request and can be
undone. Erasing takes what is about the person out of every table the law does not oblige the instance
to keep, and cannot. The person has no button for either: both are an operator's.

## Who, and what must be true first

- Close: `users.block`. Reopen: `users.edit` **and** `users.block`. Erase: `users.destroy`.
- Rank over every live role of the person, and never one's own account.
- The floor: the last active operator, and the last holder of an open-ended `instance:manage` grant, can
  be neither closed nor erased. The floor is counted under one lock for the instance. Nor can an
  organisation's last undated administrator (#301), until it has another or is archived.
- The same services run behind the bulk actions of `03-governance`: a refused row carries the same
  key and the rest of the batch goes on.
- **Only for an operator who speaks for the instance** (acting in its own organisation, or holding the permission
  for every organisation): an account is not one organisation's. Anyone else is 403 `user.instance_only`, whatever
  their role grants, and finds their customers at [the people of an organisation](people-of-an-organisation.md) ([D-013](../../decisions/D-013-whose-people-an-operator-sees.md)).

## The map

```mermaid
flowchart TD
  A["Active"] -->|"POST deactivate"| D["Disabled, every session ended"]
  D -->|"POST activate"| B["Active, must sign in again"]
  A -->|"DELETE"| E{"Documents the law keeps?"}
  D -->|"DELETE"| E
  E -->|no| T["Tombstone, nobody is told"]
  E -->|yes| P["Tombstone and postponed erasures"]
  P --> N["privacy.erasure_deferred to the old address"]
  P -->|"1 January after the term"| W["The sweep deletes the document"]
  W --> X["DISCHARGED"]
  A -->|"own account, last operator, senior"| R["409 or 403, nothing done"]
```

## Journeys

### J1. An operator closes an account that is being misused

**Where they are.** The person's page, "Deactivate", with a warning that they will be signed out.

1. → `POST /admin/users/{id}/deactivate`, no body → 200 and the detail with `status: DISABLED`.
2. The panel swaps the button for "Activate" and reads the sessions again: none.

**Result.** The person's next request is refused, with the token they already hold, and no new one can
be had. A support visit in their account stops at its next request too, since the visit resolves as them.

**If, and else.**

| What is different                                        | The answer                                                               | What the operator sees                                   | What next                                |
| -------------------------------------------------------- | ------------------------------------------------------------------------ | -------------------------------------------------------- | ---------------------------------------- |
| Their own account                                        | 409 `user.no_self_deactivate`, before rank is read                       | The button should not be there                           | A colleague                              |
| A peer or a senior, by live grants                       | 403 `role.cannot_act_on_role_at_or_above_your_level`                     | Refused; status and sessions as they were                | Somebody above                           |
| The last active operator                                 | 409 `user.last_admin`                                                    | —                                                        | Promote another first                    |
| The last holder of `instance:manage`                     | 409 `user.last_instance_admin`                                           | —                                                        | Grant it to another, without an end date |
| The last undated administrator of an organisation (#301) | 409 `organization.would_leave_no_administrator`, `details.organizations` | The organisations named, each with a link to its members | Make another administrator there first   |
| Already closed                                           | 200 again, sessions ended again                                          | No change                                                | —                                        |
| Erased or unknown                                        | 404 `user.not_found`                                                     | —                                                        | Leave                                    |
| Several operators' changes at once                       | 503 `authz.administrators_busy`                                          | —                                                        | Again in a moment                        |
| The person tries to sign in                              | Told in `01-access`                                                      | —                                                        | —                                        |
| The person is in the middle of paying                    | Their next call is 401; a payment's webhook still lands                  | They see a signed-out page                               | The order is finished by the desk        |

**What else changes.** Audit `user.deactivate`; a field-history entry; every refresh token revoked. The
person is **not** told: not by mail, not at sign-in with a reason. It is in their activity feed, which
they can no longer open. Subscriptions, orders, reservations and scheduled jobs of theirs go on.

**Order and time.** The status is written under the floor lock, the tokens are revoked after it. Since
every request reads the status, the moment between is harmless.

**Can it be taken back.** J2, without the sessions.

### J2. An operator reopens it

**Where they are.** The page of a disabled account, found with the list's `status` filter.

1. → `POST /admin/users/{id}/activate` → 200, `status: ACTIVE`.

**Result.** The person may sign in again. Nothing signs them in. A token from before the closing does
not come back, where it names its session, since that session was revoked
[src/plugins/auth.plugin.ts].

**If, and else.**

| What is different                          | The answer                       | What the operator sees           | What next                     |
| ------------------------------------------ | -------------------------------- | -------------------------------- | ----------------------------- |
| `users.edit` without `users.block`         | 403                              | No button, or "you may not"      | A grant that has both         |
| Closed by somebody above, held by a senior | 403 rank                         | Refused, still disabled          | Somebody above                |
| Already active                             | 200                              | No change                        | —                             |
| Erased                                     | 404: a tombstone is not reopened | The page of a person who is gone | **Dead end**, as it should be |

**What else changes.** Audit `user.activate`. The person is not told that they may come back: the
operator writes to them.

**Order and time.** Idempotent. Two operators, one closing and one opening: the later stands.

**Can it be taken back.** J1.

### J3. An operator erases a person who asked for it

**Where they are.** A request in hand, the identity of the asker checked. The panel asks twice, and
should show what will be kept before the second question (no operation says it: see below).

1. They read what hangs on the account: open orders, money in the wallet, memberships. Those are other
   screens; nothing here refuses because of them.
2. They offer a copy first, if it was asked for: only the person can make it
   ([privacy-and-retention.md](privacy-and-retention.md)), and it goes with the account.
3. → `DELETE /admin/users/{id}` → 204.
4. The panel returns to the list. The person is not in it.

**Result.** The row is a tombstone: `status: DISABLED`, erased at now, every naming column empty, the
email replaced by one that cannot be delivered. Children tables were deleted, emptied or cut loose
each according to the one map of personal data [src/services/privacy/personal-data.ts], deepest first.
Orders, the wallet and its ledger, and other records of money are retained. Accounts absorbed into this
one are erased with it. Documents the law keeps are postponed: each has a date, 1 January after the
years the instance keeps such documents, fixed now and not moved by a later change of the setting.
Where the helpdesk runs (#182 C12), each of their open tickets closes and a live chat of theirs ends, the
desk is told after the commit, the files they sent go with their stored objects, and with a proved address
the guest tickets opened with it are blanked too and every guest link to it refused afterwards
([copy and erasure](../00-whole-journeys/data-copy-and-erasure.md)).

**If, and else.**

| What is different                                        | The answer                                                                                              | What the operator sees  | What next                                                                        |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ----------------------- | -------------------------------------------------------------------------------- |
| Their own account                                        | 409 `user.no_self_delete`                                                                               | —                       | A colleague                                                                      |
| A peer or a senior                                       | 403 rank, before anything was removed                                                                   | —                       | —                                                                                |
| The last operator or instance holder                     | 409 `user.last_admin` / `user.last_instance_admin`; the stored data copies and their rows are untouched | —                       | Promote first                                                                    |
| The last undated administrator of an organisation (#301) | 409 `organization.would_leave_no_administrator`, `details.organizations`; nothing is scrubbed           | The organisations named | Below: never a dead end                                                          |
| Already erased, unknown                                  | 404, never a second 204                                                                                 | —                       | Treat it as done                                                                 |
| The network dies                                         | Unknown                                                                                                 | —                       | Again: 404 is the proof                                                          |
| A signed-in person                                       | Their next request is 401                                                                               | —                       | —                                                                                |
| Money in the wallet                                      | 204. The balance stays on a wallet nobody can open                                                      | Nothing said so         | Pay it out first. A decision to make                                             |
| An open order                                            | 204. The order stays with its own snapshot                                                              | —                       | The desk finishes it without an account                                          |
| The file store is slow                                   | Each stored copy is given two seconds, then left; the erasure goes on                                   | —                       | A leftover object has no pointer: its row is erased (_unverified_ what finds it) |
| Somebody is bulk-erasing twenty                          | Each row by its own rules; one refused row does not stop the rest                                       | A result per row        | —                                                                                |

**When they run an organisation.** The person has a right to the erasure, so the 409 is a step and not an
answer to them. For each organisation it names, the operator either makes another member an undated administrator
([members](../03-governance/organization-members-and-invitations.md)), or, where there is nobody else, archives
it (`PATCH /admin/organizations/{id}` with `status: ARCHIVED`). Then the same `DELETE` goes through. A
suspended organisation still counts, because a suspension is meant to be lifted. The person can also hand it over
themselves before they ask, while they are still its administrator.

**What else changes.** Audit `user.delete`, with the operator and the id. Where documents were postponed:
one `privacy.erasure_deferred` to the address the account had, with the count, the numbers and the
earliest date; in every other case the person gets **no** word that it was done. The postponed ones
appear on the privacy desk. Search and lists drop the person at once. Files already exported are
outside. Erasure now matches guest records by verified contact only: what a guest left under the
account's address or phone goes with the account only once the account proved that address
(`emailVerifiedAt`) or phone (`phoneVerifiedAt`), as the data copy reads it (F-089).

**Order and time.** The keys of the stored copies are read first, then one transaction under the floor
lock for the database, then the files are removed (only once the erasure went through) and the notice
sent after the commit. A sign-in, an order or a message written by the person while it runs
either is before it, and goes, or meets a disabled account. The sweep of postponed documents runs about
every six hours, takes credit notes before the invoices they correct, and one it cannot delete is
raised to the operators once a day.

**Can it be taken back.** No. A restored backup brings the person back, and nothing re-applies the
erasure (_unverified_ whether a restore runbook says so).

## Seen as a product

1. **Fixed (F-172):** `deleteUserForAdmin` (`src/services/user/admin-user.service.ts`) reads the stored copies' keys first and removes the files only after the erasure has gone through.
2. A person cannot close or erase their own account: no operation under `/me` does it. Two app stores
   demand it of an app with accounts. Checked in the list of operations.
3. Nobody is told: neither of a closing, nor of a reopening, nor of a finished erasure (but for
   postponed documents). The law expects the last to be answered. Checked.
4. No preview of an erasure: what goes, what stays, how much money is on the account. The map exists
   and could be counted.
5. No check of the wallet or open orders. At least a warning. Checked: the map retains the wallet, and
   the service asks nothing.
6. No reason is asked for, on any of the three. A log that says who and not why is half a log.
7. The scenario document of the reopening says that a token from before works again. That holds only
   for a token without a session id, which nothing issues any more.
8. Closing has no end date and no state between ("may sign in, may not buy").

## Operations told here

| Operation                           | Journey | Scenario document                                                                   |
| ----------------------------------- | ------- | ----------------------------------------------------------------------------------- |
| `POST /admin/users/{id}/deactivate` | J1      | [scenario](../../endpoints/scenarios/admin-users/POST_admin_users_id_deactivate.md) |
| `POST /admin/users/{id}/activate`   | J2      | [scenario](../../endpoints/scenarios/admin-users/POST_admin_users_id_activate.md)   |
| `DELETE /admin/users/{id}`          | J3      | [scenario](../../endpoints/scenarios/admin-users/DELETE_admin_users_id.md)          |
