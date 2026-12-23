# Governance: who may do what, where, and what is left behind

Governance is the part of the back office that is about the back office. It answers four questions.
**Who may act**: roles, capabilities and the answer to "why can't they?". **Where they act**:
organisations, the people in them, and the storefronts that speak for them. **Which machines may
call**: service clients and their keys. **What is left behind**: the audit log, the field history,
internal notes, labels and the timeline that hang on every record. Saved views and bulk actions are
here too, because they are the two tools an operator uses across every list.

A person rarely opens this area to do one thing to one record. They come because somebody joined,
somebody left, something went wrong, or somebody asks "who did this?". Every journey below is written
for one of those four arrivals.

## Who takes part

| Person                         | What they hold                                                           | What they come here for                                                                  |
| ------------------------------ | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| The developer (install tier)   | Every capability that some role holds by default, level 100              | Roles, service clients, the settings only this tier may touch                            |
| The super admin                | All of that but `instance:manage` and `locales:manage`, level 80         | Roles, organisations, members, the audit log                                             |
| The organisation administrator | `organizations:manage`, `memberships:manage` **inside** one organisation | Members, invitations and storefront keys of that organisation only                       |
| The desk operator              | `orders:manage`, `content:manage`, `cases:manage`, … (level 40 and down) | Notes, labels, timelines, history on the records they work on; saved views; bulk actions |
| An invited person              | A signed-in account of any kind                                          | Accepting an invitation; choosing the organisation to act in                             |
| A partner's program            | A service-client key                                                     | Calling `/service/…` routes that modules contribute                                      |
| A storefront                   | A public storefront key                                                  | Saying which organisation's shop it is                                                   |
| The system                     | No rights, and no person                                                 | Sweeping expired grants, writing audit rows, pruning                                     |

## The map of the features

```mermaid
flowchart TD
  subgraph WHO["Who may act"]
    ME["What may I do: GET /admin/me"]
    ROLES["Roles and their grants"]
    WHY["Why can't they: permissions/explain"]
  end
  subgraph WHERE["Where they act"]
    ORG["Organisations"]
    MEM["Members and invitations"]
    DEP["Departments: the teams of an organisation"]
    SFK["Storefront keys"]
  end
  subgraph MACHINE["Which machines call"]
    SVC["Service clients and keys"]
  end
  subgraph TRACE["What is left behind"]
    AUD["Audit log: who did what"]
    HIS["Change history: which value became which"]
    TL["Timeline: what happened to the record"]
    REM["Remarks: what we say about it"]
    LAB["Labels: how we mark it"]
  end
  subgraph TOOLS["Across every list"]
    SV["Saved views"]
    BULK["Bulk actions"]
  end
  ROLES -->|"a role is given to a person (02-people)"| ME
  ROLES -->|"a role is given inside an organisation"| MEM
  ORG --> MEM
  ORG --> SFK
  MEM --> ME
  ME --> WHY
  ROLES --> AUD
  ROLES --> HIS
  SVC --> AUD
  SV --> BULK
  BULK --> LAB
  BULK --> AUD
  REM -->|"@mention"| MEM
```

## The states its records move through

| Record                   | States                                                                                 | Who moves it, and can it go back                                                                                                              |
| ------------------------ | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Role                     | custom, system                                                                         | A custom role is made and deleted here. A system role is made by the install, never deleted, and its grants return on the next reference sync |
| Role grant               | in force, kept (its module is off), gone                                               | `PUT …/capabilities`; history keeps it                                                                                                        |
| Role held by a person    | live, expired, swept                                                                   | The date decides at once; a sweep removes the row later ([src/services/authz/grant-sweep.service.ts])                                         |
| Organisation             | `ACTIVE`, `SUSPENDED`, `ARCHIVED`, deleted                                             | All back and forth but deletion, which needs `SUSPENDED` or `ARCHIVED` and has no undo                                                        |
| Organisation key         | held, retired                                                                          | A key once held by one organisation is never given to another                                                                                 |
| Membership               | `INVITED`, `ACTIVE`, `SUSPENDED`; on top of it expired, and its organisation suspended | Declared status is kept; the **effective** status is worked out on each request                                                               |
| Invitation               | `PENDING`, then one of `ACCEPTED`, `REVOKED`, `EXPIRED`                                | One way. Seven days                                                                                                                           |
| Storefront key           | `ACTIVE`, `REVOKED`                                                                    | One way                                                                                                                                       |
| Service client           | `ACTIVE`, `DISABLED`                                                                   | Back and forth; never deleted                                                                                                                 |
| Service-client key       | `LIVE`, then `EXPIRED` or `REVOKED`                                                    | One way; at most two live                                                                                                                     |
| Timeline node            | recorded, confirmed                                                                    | One way                                                                                                                                       |
| Remark                   | there, edited, pinned or not, gone                                                     | Deleting is final                                                                                                                             |
| Label assignment         | on, off                                                                                | Back and forth, not recorded                                                                                                                  |
| Saved view               | private, by role, for all; default or not                                              | Its owner alone; a shared one whose owner is gone, a holder of `settings:manage`                                                              |
| Audit row, change record | written                                                                                | Append only                                                                                                                                   |

## What every call in this folder may answer

The files do not repeat this table. Each row is met on **every** `/admin` operation below, in this
order, before the operation's own refusals.

| What is different                                                          | Answer                                                    | What the person sees                              | What next                                                                                     |
| -------------------------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| No session, a malformed token, a session revoked elsewhere                 | 401 `auth.missing_or_invalid_access_token`                | The sign-in screen                                | Sign in; return to the same address                                                           |
| The access token ran out                                                   | 401 `auth.access_expired`                                 | Nothing, if the panel refreshes quietly           | Refresh once, repeat the call. A read may be repeated; a write should be re-read first        |
| Cookie and bearer together                                                 | 400 `auth.two_transports`                                 | A fault of the client                             | Send one                                                                                      |
| A support session (acting as a customer) is in the browser                 | 403 `auth.support_session_cannot_use_the_admin_area`      | Every panel call fails                            | `POST /auth/impersonate/stop`, then reload                                                    |
| A customer account, or an operator who was blocked or demoted a second ago | 403 `auth.administrator_access_required`                  | "Administrators only"                             | Nobody to ask but another administrator                                                       |
| First sign-in with the initial password                                    | 403 `auth.password_change_required`                       | The change-password form                          | Change it, come back                                                                          |
| `X-Organization` names an unknown, suspended or foreign organisation       | 403 `authz.organization_unknown_or_not_a_member`          | One sentence that does not say which of the three | Pick another organisation from `GET /me/organizations`                                        |
| The permission is missing                                                  | 403 `auth.you_do_not_have_permission_to`                  | The button should not have been there             | Read `GET /admin/me` again; ask an administrator to use [explain](permissions-and-denials.md) |
| The body or query does not fit the schema                                  | 400 with field details                                    | The fields marked                                 | Correct and send again                                                                        |
| The instance asks for a second factor on writes, and the last one is old   | 403 step-up required                                      | The factor dialog                                 | Confirm, then repeat the same write                                                           |
| The write went out and the network died                                    | Nothing                                                   | A spinner that ends in "no answer"                | No operation here takes an `Idempotency-Key`: re-read the record before pressing again        |
| Another language                                                           | Same status, same key, message in the language negotiated | The sentence in their language                    | `key` is stable: the panel may hold its own sentence                                          |

The 401 and 403 gates run before the body is read; the step-up runs **after** the body was validated,
so a person is never sent for a second factor over a form with a mistake in it.

Right to left changes nothing on the wire. What must stay left to right inside a Persian or Arabic
page: role, capability, label and organisation keys, tokens, key prefixes, CIDR ranges, ids, and the
JSON of an audit row's metadata. Money appears in this folder only inside other records' history
(an order's totals), as integers of minor units with no currency beside them.

## Neighbours

The other folders, and what each tells, are listed in
[the manifest](../manifest.json); the form of a file is in [the guide](../README.md).

- **01-access** — signing in, second factors, step-up, support sessions.
- **02-people** — the account's page: giving a role to a person, ending a role on a date, blocking.
- **04-instance** — the settings whose history is restored from here, features, modules.
- **05-content-model, 06-editorial, 11-order-desk, 14-messaging** — the records remarks, labels,
  timelines, histories and bulk actions hang on.
- **15-data-support** — exports, among them the audit log as a file.

Reference: [authorization](../../authorization.md), [service clients](../../service-clients.md),
[the panel's foundation](../../admin-panel/foundation.md),
[the panel's screens](../../admin-panel/screens.md).

## Files

| File                                                                               | What a person does in it                                                  |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| [roles.md](roles.md)                                                               | Make, shape, hand over and delete a role                                  |
| [permissions-and-denials.md](permissions-and-denials.md)                           | See what I may do, browse the catalogue, find out why somebody is refused |
| [organizations.md](organizations.md)                                               | Open, rename, suspend and delete an organisation                          |
| [organization-members-and-invitations.md](organization-members-and-invitations.md) | Bring people in, bound them, suspend them, let them go; accept; switch    |
| [departments.md](departments.md)                                                   | Make an organisation's teams, put people on them, name a lead             |
| [storefront-keys.md](storefront-keys.md)                                           | Let a storefront say whose shop it is                                     |
| [service-clients.md](service-clients.md)                                           | Give a partner's program a key, rotate it, cut it off                     |
| [audit-log.md](audit-log.md)                                                       | Find out who did something                                                |
| [change-history.md](change-history.md)                                             | See what a value was, find when it became so, put it back                 |
| [labels.md](labels.md)                                                             | Make a vocabulary of marks, restrict it, mark records                     |
| [remarks.md](remarks.md)                                                           | Talk to colleagues on a record                                            |
| [timeline.md](timeline.md)                                                         | Read a record's story and vouch for a step                                |
| [saved-views.md](saved-views.md)                                                   | Keep and share a filter                                                   |
| [bulk-actions.md](bulk-actions.md)                                                 | Act on many records at once                                               |
