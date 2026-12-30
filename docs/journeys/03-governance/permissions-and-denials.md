# Permissions and denials

Three questions an operator asks of the back office itself: what may I do, what is there to be
allowed, and why was this person refused. The first is answered on every page load, the second when a
role is designed, the third when somebody telephones.

## Who, and what must be true first

- Any **operator** may ask about themselves with `GET /admin/me`; it needs a session and no permission.
- The catalogue and _explain_ need `roles.view` (capability `users:manage`). Explaining **somebody else**
  needs `users.view` as well.
- Two vocabularies. **Capabilities** are coarse and are what a role holds (`users:manage`).
  **Permissions** are fine and are what a route asks (`users.list`). A capability delivers a set of
  permissions; content types add theirs while the instance runs.
- **The acting organisation** (`X-Organization`, by key; absent means root) changes the answer. Inside an
  organisation other than root, a person's capabilities are **replaced** by those of the role their
  membership names, plus `instance:manage` if they hold it globally. A super admin acting inside a small
  organisation as a plain member may do less there than at root.
- An operator of one organisation may ask about its own people and staff. Anybody else is 404, as somebody who does not
  exist ([D-013](../../decisions/D-013-whose-people-an-operator-sees.md)).

## The map

```mermaid
flowchart TD
  P["Panel opens"] --> M["GET /admin/me"]
  M --> S["Sidebar, buttons, widgets drawn"]
  S -->|"switch organisation"| M
  S -->|"a 403 on a drawn button"| M
  T["Colleague says: it refuses me"] --> E["GET /admin/permissions/explain"]
  E --> R{"reason"}
  R -->|"no_admin_identity / account_not_active"| U["02-people: the account"]
  R -->|"not_a_member / capability_not_in_organization_role"| O["Organisation members"]
  R -->|"grant_expired"| X["02-people: extend the role"]
  R -->|"no_roles_in_context / no_grant_covers"| RO["Roles"]
  R -->|"unknown_permission"| TY["A typing mistake, or a module is off"]
  R -->|"granted"| CA["Stale page: reload"]
```

## Journeys

### J1. Open the panel and see what is mine

**Where they are.** Just signed in, an empty shell.

1. The shell loads → `GET /admin/me` → id, email, names, `role: "ADMIN"`, `roles` (the keys of the
   roles held **globally**), `capabilities` and `permissions` (as they stand **in the acting
   organisation**), `level` (the rank of the highest role held there: an act on a role, or on somebody who
   holds one, asks for a rank above theirs), and `organization { id, key, name, isRoot }`.
2. The shell draws the sidebar and hides what is not covered.
3. They switch organisation in the user menu (the list is
   [GET /me/organizations](organization-members-and-invitations.md)) → every cache is dropped →
   `GET /admin/me` again with the new header.

**Result.** The panel shows what the server would allow. Hiding is a courtesy: the server decides.

**If, and else.**

| What is different                                      | Answer                                           | What they see                                                   | What next                                                   |
| ------------------------------------------------------ | ------------------------------------------------ | --------------------------------------------------------------- | ----------------------------------------------------------- |
| An operator with no role                               | 200, empty lists                                 | A shell with nothing in it: say "no role has been given to you" | Ask an administrator                                        |
| Their role lapsed at noon and it is one minute past    | 200, without it                                  | Menus vanish at the next load                                   | The end date is judged at the read, not when the sweep runs |
| Acting inside an organisation as a member with no role | 200, empty `capabilities`, full `roles`          | Two lists that seem to disagree                                 | `roles` is global; draw from `capabilities`                 |
| The organisation was suspended while the page was open | 403 `authz.organization_unknown_or_not_a_member` | Everything fails at once                                        | Fall back to root and say so                                |
| A role was widened a second ago                        | 200, new set                                     | A reload shows it                                               | Caches are dropped on every grant change                    |

**What else changes.** Nothing.

**Order and time.** Read it again after any 403 on a thing that was drawn, after a switch, and when the tab
comes back from a long sleep.

**Can it be taken back.** Nothing to take back.

### J2. Browse everything that can be allowed

**Where they are.** Designing a role, or writing down who may do what.

1. `GET /admin/permissions` → groups, in them resources, in them actions, each with a label in the
   reader's language and `developerOnly` where it belongs to the install tier. Content types appear as they
   exist now.

**Result.** A tree to search.

**If, and else.**

| What is different                  | Answer | What they see                                       | What next                   |
| ---------------------------------- | ------ | --------------------------------------------------- | --------------------------- |
| An action with no translated label | 200    | The raw key in place of a word                      | Show the key in a code face |
| A content type made a minute ago   | 200    | It is there                                         | Nothing                     |
| `users:read` only                  | 403    | Nothing: the catalogue is for those who shape roles | Ask for `users:manage`      |

**What else changes.** Nothing. **Order and time.** Safe to cache for a session, but not across a deploy or a
new content type. **Can it be taken back.** Nothing to take back.

### J3. Find out why somebody is refused

**Where they are.** A colleague says "I can't publish". The administrator opens the colleague's page or the
roles screen and the _Why can't they?_ tool: person, permission, organisation.

1. `GET /admin/permissions/explain?permission=entries.publish&userId=…&organization=…` → `granted` or not,
   a `reason` with a sentence in the reader's language, the roles that were weighed (each by `label`) and through which
   grant each covers it, and the capability that is missing.
2. The screen links the reason to the place that cures it, as in the map.

**Result.** A named cause instead of a guess.

| Reason                                     | What it means                                                           | Where it is cured                                                         |
| ------------------------------------------ | ----------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `granted`                                  | The server would allow it now                                           | They have an old page open, or it is the record and not the right         |
| `unknown_permission`                       | No such permission here                                                 | Spelling, or a module is off. Answered **before** the person is looked up |
| `no_admin_identity`                        | A customer account                                                      | 02-people                                                                 |
| `account_not_active`                       | Blocked or deleted                                                      | 02-people                                                                 |
| `not_a_member`                             | No live membership there, or the asker may not be told about that place | Members                                                                   |
| `grant_expired`                            | The role that would cover it has lapsed                                 | 02-people, extend                                                         |
| `no_roles_in_context`                      | Nothing held here                                                       | Give a role                                                               |
| `capability_not_in_organization_role`      | Held at root, and not in this organisation's role                       | Change the member's role, or act at root                                  |
| `no_grant_covers`                          | Roles, but none of them                                                 | Change the role, or give another                                          |
| `developer_tier_not_reachable_by_wildcard` | Cannot be reached today [src/services/authz/denial-explainer.ts]        | —                                                                         |

**If, and else.**

| What is different                                             | Answer                                   | What they see                                  | What next                                 |
| ------------------------------------------------------------- | ---------------------------------------- | ---------------------------------------------- | ----------------------------------------- |
| About oneself                                                 | 200 with `roles.view` alone              | One's own answer                               | —                                         |
| About another, without `users.view`                           | 403 `auth.you_do_not_have_permission_to` | A refusal to explain a refusal                 | Ask somebody with it                      |
| No such account                                               | 404 `user.not_found`                     | "Not found"                                    | Check the id                              |
| An organisation administrator asks about another organisation | 200, `not_a_member`                      | The same answer as for a stranger              | On purpose: it must not tell who is where |
| Asked by the person who is refused, without `roles.view`      | 403                                      | **Dead end**: the person in trouble cannot ask | An administrator asks for them            |

**What else changes.** Nothing, and it is not audited: asking leaves no trace.

**Order and time.** The answer is now. A grant that ends in an hour answers `granted`.

**Can it be taken back.** Nothing to take back.

## Seen as a product

1. _Explain_ is one permission at a time. "Everything this person cannot do that their colleague can" is what a
   supervisor asks (checked: no such operation).
2. The refused person gets 403 with no route to the explanation; the panel could offer "send this to an
   administrator" with permission, organisation and time (checked: no operation to send it).
3. `GET /admin/me` gives role **keys**, not names; a user menu wants the name in their language (checked).
4. `roles` global and `capabilities` contextual in one answer invite a client to draw from the wrong one (checked).
5. _Explain_ judges rights, not records: "you may edit entries, but not this one, because it is restricted to
   another role" is not answered here (checked).

Open questions: should a person be able to explain their own refusal without `roles.view`? Should asking about
another person be audited?

## Operations told here

| Operation                        | Journey | Scenario document                                                                        |
| -------------------------------- | ------- | ---------------------------------------------------------------------------------------- |
| `GET /admin/me`                  | J1      | [scenario](../../endpoints/scenarios/admin-auth/GET_admin_me.md)                         |
| `GET /admin/permissions`         | J2      | [scenario](../../endpoints/scenarios/admin-permissions/GET_admin_permissions.md)         |
| `GET /admin/permissions/explain` | J3      | [scenario](../../endpoints/scenarios/admin-permissions/GET_admin_permissions_explain.md) |
