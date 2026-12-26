# Organisations

An organisation is a company inside the instance: its own orders, entries, carts, cases, settings
overrides, members and storefronts. Every instance has one that is the instance itself, _root_; most
instances never have another. This file is the life of an organisation from opening to deletion.

## Who, and what must be true first

- **Platform administrator**: acts at root (no `X-Organization`, or root's key) and holds
  `organizations:manage`. Only they may list and create.
- **Organisation administrator**: acts **inside** the organisation in the path, through a membership whose
  role grants `organizations:manage`. They may read it, edit its name and particulars (not its `key` or `status`), and
  delete it once somebody at root has suspended or archived it; to
  everybody else's they get a 404, decided before any row is read
  [src/services/organization/organization-access.ts].
- Permissions: `organizations.list`, `.view`, `.create`, `.edit`, `.destroy`.
- **The key** is an address: it is what `X-Organization` carries and it names the storefront's cart cookie. It is
  `^[a-z0-9][a-z0-9_-]{1,62}$`, lower-cased on the way in.
- `isRoot` cannot be set by anybody: the database allows exactly one.

## The map

```mermaid
stateDiagram-v2
  [*] --> ACTIVE: POST /admin/organizations
  ACTIVE --> SUSPENDED: PATCH status
  SUSPENDED --> ACTIVE: PATCH status
  ACTIVE --> ARCHIVED: PATCH status
  ARCHIVED --> ACTIVE: PATCH status
  ARCHIVED --> SUSPENDED: PATCH status
  SUSPENDED --> Deleted: DELETE, cascades 35 relations
  ARCHIVED --> Deleted: DELETE, cascades 35 relations
  Deleted --> [*]: the key stays retired
  note right of SUSPENDED: members act as suspended, storefront keys refused
  note right of ARCHIVED: refused like suspended
```

Root never leaves `ACTIVE`, never changes key and is never deleted.

## Journeys

### J1. Open a new organisation

**Where they are.** _People → Organisations_, at root. A table, usually of one row.

1. The table → `GET /admin/organizations` with `page`, `pageSize`, `q` on name and key, `sort` (`isRoot`,
   `name`, `key`, `createdAt`; default root first, then name) → `{ organizations, total, page, pageSize }`.
   Each row carries `memberCount`.
2. _New organisation_: key, name, and what is known of legal name, registration number, VAT id and its
   country, contact email and phone.
3. Press → `POST /admin/organizations` → 201 `{ organization }`.
4. The natural next three steps, none of which is done for them: invite its first administrator
   ([members](organization-members-and-invitations.md)), issue a storefront key
   ([storefront keys](storefront-keys.md)), override its settings (04-instance).

**Result.** An `ACTIVE` organisation with nobody in it, and with its default stock location, so its first piece of
stock can be filed (#348). The person who made it is **not** a member; they reach it
from root, and cannot act inside it until they are.

**If, and else.**

| What is different                                  | Answer                                     | What they see                                                          | What next                                        |
| -------------------------------------------------- | ------------------------------------------ | ---------------------------------------------------------------------- | ------------------------------------------------ |
| Acting inside an organisation                      | 403 `organization.platform_admin_required` | "Only a platform administrator may do that", on the list and on create | Switch to root, if they are in it with the right |
| Key with a space, one character, a leading dash    | 400                                        | The key marked                                                         | Correct                                          |
| Key in use                                         | 409 `organization.key_already_exists`      | "An organization with the key … already exists"                        | Choose another                                   |
| Key **retired** (another organisation had it once) | 409 `organization.key_already_exists`      | The same sentence; nothing is made                                     | Choose another (Fixed 1)                         |
| Two with one key at once                           | One 201, one 409                           | As above                                                               | Choose another                                   |
| Lost answer, pressed again                         | 409                                        | An error over a success                                                | Reload the list before saying so                 |
| Only root exists                                   | 200, one row                               | An instance with one company: the page may be quiet about it           | —                                                |
| A search in another script                         | 200                                        | Case-insensitive contains, on name and key                             | —                                                |

**What else changes.** Audit: `organization.create`. No notification, no event (checked).

**Order and time.** Claim and row are written in one transaction: a refused key leaves no organisation.

**Can it be taken back.** Suspend, then delete. The key is spent for good.

### J2. Correct its particulars, rename it, move its key

**Where they are.** Its page.

1. Opens → `GET /admin/organizations/{id}` → `{ organization }`.
2. Edits → `PATCH /admin/organizations/{id}` → 200 with the row as it stands.

**Result.** The new particulars. Invoices and letters already rendered keep the old.

**If, and else.**

| What is different                                   | Answer                                      | What they see                                         | What next                                                                               |
| --------------------------------------------------- | ------------------------------------------- | ----------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Not at root and not inside it, or it does not exist | 404 `organization.not_found`                | "Not found" in all three cases                        | Switch to it, or to root                                                                |
| Root's key                                          | 409 `organization.root_cannot_be_rekeyed`   | The key field should be read only for root            | —                                                                                       |
| Root's status to anything but `ACTIVE`              | 409 `organization.root_cannot_be_suspended` | No status control for root                            | —                                                                                       |
| A key that anybody else has or had                  | 409 `organization.key_already_exists`       | The key marked; the organisation keeps the one it had | Choose another                                                                          |
| A key this organisation had before                  | 200                                         | An undo                                               | Traffic returns to where it was going                                                   |
| Its own administrator sends `key` or `status`       | 403 `organization.platform_admin_required`  | "Only a platform administrator may do that"           | Ask somebody at root; the name and particulars stay theirs to edit                      |
| A platform administrator moves the key              | 200                                         | Clients of the organisation still send the old key    | 403 `authz.organization_unknown_or_not_a_member` for them until they replace the header |

**What else changes.** On a key or status change, every cached storefront of it is dropped, so carts (whose cookie is
named by the key) look empty to shoppers after a re-key `_unverified_` in the cart's code; the resolution itself is
checked [src/services/organization/organization-admin.service.ts]. Audit: `organization.update`, with the fields sent and the
`key` or `status` they became.

**Order and time.** The old key is claimed first, then the new, then the row moves. Two organisations asking for one
key at once: one wins by the index.

**Can it be taken back.** Yes: the old key is kept for it alone.

### J3. Suspend it, or put it away

**Where they are.** Its page, the status control; usually after a contract ended or a payment did not come.

1. `PATCH /admin/organizations/{id}` `{ status: "SUSPENDED" }` (told in J2's operation) → 200.

**Result.** From the next request: each member's **effective** status there is `SUSPENDED`; naming it in
`X-Organization` is 403; its storefront keys resolve to nothing (400 `storefront.unknown_key` to the shop); pending
invitations answer 410 `organization.invitation_organization_inactive`. Nothing of its data is touched, and
members' own declared status is left as it was.

**If, and else.**

| What is different                                   | Answer                                     | What they see                                                          | What next                                     |
| --------------------------------------------------- | ------------------------------------------ | ---------------------------------------------------------------------- | --------------------------------------------- |
| Its own administrator tries it                      | 403 `organization.platform_admin_required` | "Only a platform administrator may do that"                            | Ask somebody at root                          |
| `ARCHIVED` instead                                  | 200                                        | The same refusals for everybody                                        | It can be deleted as a suspended one can (J4) |
| An order, a payment or a scheduled job is under way | 200                                        | What was begun at the bank goes on; what follows is each feature's own | `_unverified_` here                           |
| Second click                                        | 200                                        | No change                                                              | —                                             |

**What else changes.** No email to the members (checked). Audit: `organization.update`, with the status it became. The shop's front simply stops being a shop.

**Order and time.** No cache between this and the members' next request: memberships are read each time. A
storefront's resolution is cached and is busted here.

**Can it be taken back.** Entirely: `status: ACTIVE` and everything is as before. A member who lost the back office
while it was suspended, because their other membership ended meanwhile, has it again at once, under
`organization_members_reach_admin` (audit `account.admin_reach_granted`, cause `organization_reactivated`).

### J4. Delete it

**Where they are.** Its page, suspended or archived, in the danger zone.

1. Press → `DELETE /admin/organizations/{id}` → 200 `{ deleted: true }`.

**Result.** It and everything of it is gone: members, orders, entries, carts, cases, warranty registrations, coupons,
invitations, storefront keys, 35 relations in all. Short-link codes stay claimed so that no printed code is given away.
Its audit rows move to root.

**If, and else.**

| What is different                      | Answer                                       | What they see                                                                         | What next                                                             |
| -------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Still `ACTIVE`                         | 409 `organization.suspend_before_deleting`   | The count of members, orders and entries that would go. Good words for a confirmation | Suspend; look again; delete                                           |
| Root                                   | 409 `organization.root_cannot_be_deleted`    | No button                                                                             | —                                                                     |
| Gone already, or not theirs            | 404 `organization.not_found`                 | "Not found"                                                                           | —                                                                     |
| Once suspended or archived             | 200 at the first call                        | **No** counts, no typed confirmation: the panel must ask them itself                  | Read `memberCount`; the orders and entries counts are only in the 409 |
| A big organisation                     | The request holds one transaction to the end | A long spinner, perhaps a gateway timeout                                             | Reload: it is gone or it is not, never half                           |
| Someone reactivated it a second before | 409 or 200, whichever read came first        | —                                                                                     | Status is read before the transaction, not under a lock               |

**What else changes.** Storefront resolutions dropped; the key retired for ever. Files in storage that belonged to its
media: `_unverified_`, except the helpdesk's: the files sent on its conversations lose their rows and their stored
objects in the delete, unless another organisation's asset holds the same bytes (#182 C12). Members' accounts stay, with one membership less. Nobody is told.

**Order and time.** Deliberately two calls, so that the first is a thing that can be undone.

**Can it be taken back.** No. Only a database backup.

## Seen as a product

1. **Fixed (F-031):** `createOrganization` (`src/services/organization/organization-admin.service.ts`) writes the row and claims the key in one transaction, so a refused key leaves no organisation.
2. **Fixed (F-032):** `PATCH /admin/organizations/{id}` asks `assertPlatformAdmin` when the body carries `key` or `status`, so an
   organisation's own administrator is answered 403 `organization.platform_admin_required` and edits only the name and the
   particulars (`src/routes/admin/organizations.routes.ts`).
3. **Fixed (F-039):** creating, changing and deleting an organisation write `organization.create`, `.update` (the fields sent, and the
   `key` or `status` they became) and `.delete`. The last is in the instance's own log, since the company's goes with it.
4. **Fixed (F-301):** `deleteOrganization` deletes an `ARCHIVED` organisation directly, as a `SUSPENDED` one; only an `ACTIVE` one
   is 409 `organization.suspend_before_deleting` (`src/services/organization/organization-admin.service.ts`).
5. The counts are in the refusal only. Offer them on the organisation, so that the confirmation can be honest after
   suspension too (checked).
6. Members learn of a suspension by being refused. Send one letter (checked: none).
7. No export before deletion; a departing customer's company asks for its data (15-data-support has the parts, no
   "everything of one organisation" `_unverified_`).
8. The list has no filter by status (checked): finding the suspended ones is by eye.
9. A postal or billing address is not part of the view (checked), while the legal particulars are.

Open questions: should an organisation administrator be able to delete their own organisation? Should deletion have a
waiting period like an account's?

## Operations told here

| Operation                          | Journey | Scenario document                                                                          |
| ---------------------------------- | ------- | ------------------------------------------------------------------------------------------ |
| `GET /admin/organizations`         | J1      | [scenario](../../endpoints/scenarios/admin-organizations/GET_admin_organizations.md)       |
| `POST /admin/organizations`        | J1      | [scenario](../../endpoints/scenarios/admin-organizations/POST_admin_organizations.md)      |
| `GET /admin/organizations/{id}`    | J2      | [scenario](../../endpoints/scenarios/admin-organizations/GET_admin_organizations_id.md)    |
| `PATCH /admin/organizations/{id}`  | J2, J3  | [scenario](../../endpoints/scenarios/admin-organizations/PATCH_admin_organizations_id.md)  |
| `DELETE /admin/organizations/{id}` | J4      | [scenario](../../endpoints/scenarios/admin-organizations/DELETE_admin_organizations_id.md) |
