# An operator leaves the company

The last day at noon. Somebody has the keys to orders, money and people's addresses, and by one o'clock they
must have none, while their work goes on under other names. The system ends their access in a minute and knows
almost nothing about their work.

## Who, and what must be true first

- **Their manager** (people and roles), **a developer** for shared secrets, **their successor**.
- The leaver is not the last one who can give roles. If they are, [make another](first-day-of-an-operator.md) first.

## The walk in one picture

```mermaid
sequenceDiagram
  participant M as Manager
  participant A as API
  participant L as Leaver's browser
  participant J as Jobs
  participant S as Successor
  M->>A: "what do they hold: cases, schedules, keys"
  M->>A: "PUT /admin/users/{id}/roles (none)"
  M->>A: "PATCH /admin/users/{id}/role CUSTOMER"
  M->>A: "POST /admin/users/{id}/sessions/revoke-all"
  A-->>L: 401 at the next press
  M->>A: "DELETE /admin/organizations/{id}/members/{userId}"
  M->>A: "POST /admin/users/{id}/deactivate"
  M->>A: "POST /admin/cases/{id}/assign, one by one"
  J->>A: "their schedules: disabled at the next run"
  A->>S: "export_schedule.disabled, report_schedule.disabled (to operations)"
  M->>A: "GET /admin/audit-logs/?actorId="
```

## The walk

### Before noon: what hangs on them

1. Cases: `GET /admin/cases/?assignedToId=…` ([case desk](../15-data-support/case-desk.md) J3). One by one to
   others; there is no bulk assign.
2. Schedules they made: [exports](../15-data-support/export-schedules.md) and
   [reports](../15-data-support/report-schedules.md). They run **in their name and with their rights**: make them
   anew under the successor.
3. [Saved views](../03-governance/saved-views.md) shared by role or with all: they belong to the owner, nobody
   else can edit them, and a role's view is seen through **its owner's** roles: it vanishes for the others when
   the roles are taken. Copy what matters.
4. Drafts on [the order desk](../11-order-desk/starting-a-draft.md) (72 hours anyway), scheduled
   [entries](../06-editorial/publishing-and-scheduling.md) and [broadcasts](../14-messaging/broadcasts.md):
   these are the instance's and go out as planned.
5. Machine keys they made or know: [service clients](../03-governance/service-clients.md),
   [storefront keys](../03-governance/storefront-keys.md), [webhook secrets](../14-messaging/webhooks.md),
   gateway and mail passwords, the server itself ([rotate secrets](../../runbooks/rotate-secrets.md)).

### At noon: the access, in this order

6. `PUT /admin/users/{id}/roles` with an empty list. Doing it **before** the demotion matters: roles of a
   demoted person only sleep, and wake with the next raise
   ([roles of a person](../02-people/roles-of-a-person.md) J3).
7. `PATCH /admin/users/{id}/role` to `CUSTOMER`. The panel refuses from now; **the customer's own sessions stay**.
8. `POST /admin/users/{id}/sessions/revoke-all` ([sessions and activity](../02-people/sessions-and-activity.md)).
   An access token already out lives up to its 15 minutes where it is not checked against the session
   (_unverified_ per route; the role is read fresh).
9. Remove them from each organisation
   ([members](../03-governance/organization-members-and-invitations.md) J5), → `organization.membership_removed`.
10. Open support visits end with their own ten minutes.
11. `POST /admin/users/{id}/deactivate`, if they should have no account at all. They are not told.

### After: looking back

12. `GET /admin/audit-logs/?actorId=…` for the last weeks ([audit](../03-governance/audit-log.md)), their
    [support visits](../02-people/support-visits.md) J3, exports they made
    (`GET /admin/exports/jobs`), bulk actions. The audit row of a bulk action names all its records at once.
13. Keep or erase the account? Their name stands in audit, history and remarks by id; erasure empties links and
    keeps those rows ([erasure](data-copy-and-erasure.md)).

## Decision points

- **Leave or suspend?** A holiday or an enquiry: suspend the membership, or deactivate. Roles survive both.
- **Is the account also a customer?** Then demote and stop; do not deactivate a buyer.
- **In anger?** Start at step 8, then 6, 7. Minutes count more than order.

## Where it breaks off, and how it is picked up

| Where                                      | What is left                                            | How to go on                                                           |
| ------------------------------------------ | ------------------------------------------------------- | ---------------------------------------------------------------------- |
| Demoted, roles not emptied                 | Roles asleep (`roleKeys` in the read)                   | Empty them now, or they wake with the next raise                       |
| Deactivated only                           | Everything else as it was                               | Reactivation brings all of it back                                     |
| A schedule of theirs at the next run       | Exports: disabled with a message; reports: switched off | Make them anew. Until that run, files still go to **their** recipients |
| A key they copied                          | Works                                                   | New key, then end the old; webhook secrets overlap 24 hours            |
| The last role giver was removed            | Locked out                                              | A developer, on the server                                             |
| Assigned cases of a **deactivated** person | Stay theirs                                             | Assign; if erased, they become unassigned and no filter finds them     |

## What others see at the same moment

- **Their colleagues**: shared views gone, cases without an answer. **Operations**: schedules disabled.
  **Customers**: nothing. **The leaver**: 401, without a reason; `account.session_revoked` perhaps
  ([sessions](../01-access/sessions.md)).
- **Auditor**: the role change and the sessions; **not** the organisation's removal.

## Hand-overs

Manager → successor: by hand, item by item, from five lists. Manager → developer: the secrets. Leaver → nobody.

## Seen as a product

1. **"What hangs on this person" is the missing read**, and the same answer would serve a holiday.
2. The safe order (roles, role, sessions) is knowledge. One act, "take the panel away", should do the three.
3. Shared views and schedules are owned by people and not by the house.
4. 02 says the bulk actions on accounts are told in 15-data-support
   ([people](../02-people/README.md)); they are in [03](../03-governance/bulk-actions.md).
