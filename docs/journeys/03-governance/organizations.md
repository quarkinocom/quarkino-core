# Organisations

An organisation is a company inside the instance: its own orders, entries, carts, cases, settings
overrides, members and storefronts. Every instance has one that is the instance itself, _root_; most
instances never have another. This file is the life of an organisation from opening to deletion.

## Who, and what must be true first

- **Platform administrator**: acts at root (no `X-Organization`, or root's key) and holds
  `organizations:manage`. Only they may list and create.
- **Organisation administrator**: acts **inside** the organisation in the path, through a membership whose
  role grants `organizations:manage`. They may read, edit and (if suspended) delete that one, and to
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
  Deleted --> [*]: the key stays retired
  note right of SUSPENDED: members act as suspended, storefront keys refused
  note right of ARCHIVED: refused like suspended, and cannot be deleted from here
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

**Result.** An `ACTIVE` organisation with nobody in it. The person who made it is **not** a member; they reach it
from root, and cannot act inside it until they are.

**If, and else.**

| What is different                                  | Answer                                     | What they see                                                          | What next                                                                       |
| -------------------------------------------------- | ------------------------------------------ | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Acting inside an organisation                      | 403 `organization.platform_admin_required` | "Only a platform administrator may do that", on the list and on create | Switch to root, if they are in it with the right                                |
| Key with a space, one character, a leading dash    | 400                                        | The key marked                                                         | Correct                                                                         |
| Key in use                                         | 409 `organization.key_already_exists`      | "An organization with the key … already exists"                        | Choose another                                                                  |
| Key **retired** (another organisation had it once) | 409 `organization.key_already_exists`      | The same sentence, and the organisation **has been made** all the same | Reload the list: there is an organisation with no claim on its key. See Found 1 |
| Two with one key at once                           | One 201, one 409                           | As above                                                               | Choose another                                                                  |
| Lost answer, pressed again                         | 409                                        | An error over a success                                                | Reload the list before saying so                                                |
| Only root exists                                   | 200, one row                               | An instance with one company: the page may be quiet about it           | —                                                                               |
| A search in another script                         | 200                                        | Case-insensitive contains, on name and key                             | —                                                                               |

**What else changes.** Nothing: no audit row, no notification, no event (checked).

**Order and time.** Claim and row are two writes, not one transaction.

**Can it be taken back.** Suspend, then delete. The key is spent for good.

### J2. Correct its particulars, rename it, move its key

**Where they are.** Its page.

1. Opens → `GET /admin/organizations/{id}` → `{ organization }`.
2. Edits → `PATCH /admin/organizations/{id}` → 200 with the row as it stands.

**Result.** The new particulars. Invoices and letters already rendered keep the old.

**If, and else.**

| What is different                                   | Answer                                      | What they see                                         | What next                                                                                                                       |
| --------------------------------------------------- | ------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Not at root and not inside it, or it does not exist | 404 `organization.not_found`                | "Not found" in all three cases                        | Switch to it, or to root                                                                                                        |
| Root's key                                          | 409 `organization.root_cannot_be_rekeyed`   | The key field should be read only for root            | —                                                                                                                               |
| Root's status to anything but `ACTIVE`              | 409 `organization.root_cannot_be_suspended` | No status control for root                            | —                                                                                                                               |
| A key that anybody else has or had                  | 409 `organization.key_already_exists`       | The key marked; the organisation keeps the one it had | Choose another                                                                                                                  |
| A key this organisation had before                  | 200                                         | An undo                                               | Traffic returns to where it was going                                                                                           |
| It is its own administrator who moves the key       | 200                                         | Their very next call fails                            | 403 `authz.organization_unknown_or_not_a_member`: the panel still sends the old key. It must replace the header from the answer |

**What else changes.** On a key or status change, every cached storefront of it is dropped, so carts (whose cookie is
named by the key) look empty to shoppers after a re-key `_unverified_` in the cart's code; the resolution itself is
checked [src/services/organization/organization-admin.service.ts]. Nothing is audited.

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

| What is different                                   | Answer | What they see                                                          | What next                                                        |
| --------------------------------------------------- | ------ | ---------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Its own administrator does it                       | 200    | They have locked themselves and everybody in it out                    | Only somebody at root can bring it back: for them a **dead end** |
| `ARCHIVED` instead                                  | 200    | The same refusals for everybody                                        | It cannot be deleted from here: suspend first                    |
| An order, a payment or a scheduled job is under way | 200    | What was begun at the bank goes on; what follows is each feature's own | `_unverified_` here                                              |
| Second click                                        | 200    | No change                                                              | —                                                                |

**What else changes.** No email to the members, no audit row (checked). The shop's front simply stops being a shop.

**Order and time.** No cache between this and the members' next request: memberships are read each time. A
storefront's resolution is cached and is busted here.

**Can it be taken back.** Entirely: `status: ACTIVE` and everything is as before.

### J4. Delete it

**Where they are.** Its page, suspended, in the danger zone.

1. Press → `DELETE /admin/organizations/{id}` → 200 `{ deleted: true }`.

**Result.** It and everything of it is gone: members, orders, entries, carts, cases, warranty registrations, coupons,
invitations, storefront keys, 35 relations in all. Short-link codes stay claimed so that no printed code is given away.
Its audit rows move to root.

**If, and else.**

| What is different                      | Answer                                       | What they see                                                                         | What next                                                             |
| -------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Still `ACTIVE`, or `ARCHIVED`          | 409 `organization.suspend_before_deleting`   | The count of members, orders and entries that would go. Good words for a confirmation | Suspend; look again; delete                                           |
| Root                                   | 409 `organization.root_cannot_be_deleted`    | No button                                                                             | —                                                                     |
| Gone already, or not theirs            | 404 `organization.not_found`                 | "Not found"                                                                           | —                                                                     |
| Once suspended                         | 200 at the first call                        | **No** counts, no typed confirmation: the panel must ask them itself                  | Read `memberCount`; the orders and entries counts are only in the 409 |
| A big organisation                     | The request holds one transaction to the end | A long spinner, perhaps a gateway timeout                                             | Reload: it is gone or it is not, never half                           |
| Someone reactivated it a second before | 409 or 200, whichever read came first        | —                                                                                     | Status is read before the transaction, not under a lock               |

**What else changes.** Storefront resolutions dropped; the key retired for ever. Files in storage that belonged to its
media: `_unverified_`. Members' accounts stay, with one membership less. Nobody is told.

**Order and time.** Deliberately two calls, so that the first is a thing that can be undone.

**Can it be taken back.** No. Only a database backup.

## Seen as a product

1. **Found (checked):** src/services/organization/organization-admin.service.ts:129-150 — on create the row is written
   first and the key claimed second, outside a transaction, under a comment that says "The claim FIRST". A
   **retired** key is free in `organizations` and taken in the claims, so the caller is answered 409 while an
   organisation with that key now exists. A client still sending the old tenant's key is one membership away from
   being served the new tenant: the exact accident the claim exists to prevent.
2. **Found (checked):** src/services/organization/organization-admin.service.ts:232 and src/routes/admin/organizations.routes.ts —
   an organisation's own administrator may change its `key` and its `status`. The comment at
   src/services/organization/organization-access.ts:85 says only a platform administrator may change the key;
   nothing asks.
3. **Found (checked):** no `AuditAction` for organisations exists in src/services/audit/audit.service.ts and no route here
   calls `recordAudit` for create, update, suspend or delete. Deleting a tenant leaves no trace of who did it, while
   the comment at organization-admin.service.ts:345 speaks of an audit row.
4. **Found (checked):** src/services/organization/organization-admin.service.ts:353 — an `ARCHIVED` organisation must be brought
   to `SUSPENDED` before it can be deleted, which reads backwards: archiving is further along.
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
