# Labels

Labels are the back office's own marks: "VIP", "call before shipping", "legal review". They are for operators and never shown to
customers by this surface. One vocabulary serves the whole instance, some of it may be kept for some operators, and any of thirteen kinds of
record may carry it.

## Who, and what must be true first

- **The vocabulary** (list, make, delete, restrict) is gated on the **entries** resource: `content:manage`. Otherwise 403
  `admin.missing_capability_resource`.
- **Putting one on a record** is gated on that record's resource: users, orders, entries, submissions, coupons, taxonomies, media, forms,
  specs, cases, case documents, user content, public profiles.
- A label says which kinds it may be put on (`applicableOwnerTypes`; none named means any) and who may use it (an empty list of
  operators means everyone).
- Two levels at most: a label and its children.
- Labels are instance-wide; the record they are put on is checked in the acting organisation.

## The map

```mermaid
flowchart TD
  L["GET /admin/labels/"] --> C["POST: key, name, colour, kinds, parent"]
  L --> O["GET and PUT operators"]
  O -->|"I left myself out"| X1["The label leaves my list: dead end"]
  L --> D["DELETE: with its children and every mark"]
  R["A record's page"] --> A["PUT the label on it"]
  A -->|"not for this kind"| X2["422"]
  A -->|"kept for others"| X3["403 label.not_yours_to_use"]
  A -->|"200: the record's labels"| R
  R --> U["DELETE the label from it"]
  U -->|"200"| R
  G["A list, many selected"] --> B["Bulk: apply_label, remove_label"]
```

## Journeys

### J1. Make a mark

**Where they are.** A settings-like screen, _Labels_. There is no navigation item named for it in the panel's
[screens](../../admin-panel/screens.md) `_unverified_`.

1. → `GET /admin/labels/` → every label, paged, each with `canApply` (whether this operator may put it on a record; a label kept for others is listed with `false`), its `displayName` and `translations`.
2. _New_: key (lower snake case), name, colour, description, which kinds, order, parent → `POST /admin/labels/` → 201.

**Result.** It can be put on.

**If, and else.**

| What is different                             | Answer                                  | What they see                               | What next                                                                                              |
| --------------------------------------------- | --------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| None yet                                      | 200, empty                              | "No labels"                                 | Make one                                                                                               |
| They work on orders and not on content        | 403 `admin.missing_capability_resource` | The list refused                            | They may still put a label on an order by its key, and cannot see which exist: **dead end** in a panel |
| Key "VIP client"                              | 422 `label.key_must_be_snake_case`      | The key marked                              | `vip_client`                                                                                           |
| A kind that does not exist                    | 422 `label.unknown_owner_type`          | —                                           | A client fault                                                                                         |
| The parent is gone                            | 404 `label.parent_not_found`            | The choice marked                           | Reload                                                                                                 |
| The parent is itself a child                  | 409 `label.too_deep`                    | "Two levels at most"                        | Choose its parent                                                                                      |
| The key is taken, also by one they cannot see | 409 `label.key_exists`                  | "Already exists", and it is not in the list | Another key; nobody explains which                                                                     |
| Second click                                  | 409 `label.key_exists`                  | An error over a success                     | Reload                                                                                                 |
| A mistake in the name                         | —                                       | No edit anywhere: **dead end**              | Delete (losing every mark) and make again                                                              |

**What else changes.** Audit `label.write`, operation `create`. **Order and time.** Nothing. **Can it be taken back.** J4.

### J2. Keep a label for some people

**Where they are.** A label's row.

1. → `GET /admin/labels/{id}/operators` → the ids; none means everyone.
2. Choose people (02-people's list) → `PUT /admin/labels/{id}/operators` with the **whole** set → 200.

**Result.** Others no longer see it in J1, and cannot put it on or take it off: 403 `label.not_yours_to_use`. It stays visible on
records wherever the record's labels are shown.

**If, and else.**

| What is different                  | Answer                       | What they see                                   | What next                                                                                           |
| ---------------------------------- | ---------------------------- | ----------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| A customer among them              | 422 `label.unknown_operator` | "One of those accounts is not an administrator" | Remove it                                                                                           |
| The label is gone                  | 404 `label.not_found`        | Reload                                          | —                                                                                                   |
| They left themselves out           | 200                          | The label vanishes from their own list          | These two operations still answer by id, but nothing shows the id any more: **dead end** in a panel |
| The last named operator was erased | —                            | The list becomes empty, which means everyone    | The restriction is gone without a word                                                              |
| Two people at once                 | 200, 200                     | The last set wins                               | —                                                                                                   |

**What else changes.** Audit, operation `set_operators`, with ids. **Order and time.** Asked at every put and take.
**Can it be taken back.** By another set; an empty one gives it to all.

### J3. Put a label on a record, take it off

**Where they are.** A record's page, or a row's menu.

1. Pick → `PUT /admin/labels/{key}/on/{ownerType}/{ownerId}` → 200 with the labels the record now has (key, name, colour, when).
2. The cross on a chip → `DELETE /admin/labels/{key}/on/{ownerType}/{ownerId}` → 200, the same shape.

**Result.** The chip is there, or not. Both may be repeated without harm.

**If, and else.**

| What is different                             | Answer                                       | What they see                                    | What next                                                                               |
| --------------------------------------------- | -------------------------------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------- |
| Unknown kind                                  | 400 `admin.unknown_resource`                 | A client fault                                   | —                                                                                       |
| Not their kind of record                      | 403 `admin.missing_capability_resource`      | No control                                       | —                                                                                       |
| The record is gone, or another organisation's | 404 `label.owner_not_found`                  | Reload                                           | —                                                                                       |
| The label is gone                             | 404 `label.not_found`                        | Reload the choices                               | —                                                                                       |
| Not for this kind                             | 422 `label.not_applicable_to`                | Should not have been offered                     | Filter by `applicableOwnerTypes`                                                        |
| Kept for others                               | 403 `label.not_yours_to_use`, taking off too | A chip with a cross that refuses                 | Compare with their own J1 before drawing the cross                                      |
| Page opened just now                          | 200, `labels` beside the record              | The chips, every label; `canApply` for the cross | A list narrows by `?label=<key>`                                                        |
| Second click, lost answer                     | 200                                          | —                                                | Press again: harmless                                                                   |
| Forty orders at once                          | —                                            | —                                                | [Bulk](bulk-actions.md): `apply_label`, `remove_label` on entries, orders, users, cases |

**What else changes.** Nothing: no audit row, no history line, no event, no notification (checked). Who put "fraud" on a customer is
stored on the mark (`assignedById`) and served by no operation; the answer says only when.

**Order and time.** Two people putting the same one: one row.

**Can it be taken back.** By the other call.

### J4. Retire a label

**Where they are.** Its row.

1. → `DELETE /admin/labels/{id}` → 204.

**Result.** It, its children, and every mark of all of them are gone.

**If, and else.** Gone already: 404 `label.not_found`. There is no refusal because it is in use and no count beforehand: the panel
cannot say "412 records" in its confirmation, and the answer does not say it after. Restricted to others: it may still be deleted by anybody
with `content:manage` who knows its id.

**What else changes.** Audit `delete` with `assignmentsRemoved`, which counts its own marks and not its children's.

**Order and time.** A bulk apply in progress starts to fail row by row with `label.not_found`.

**Can it be taken back.** No.

## Seen as a product

1. **Fixed (F-230):** a record's labels are read back and searched. Every admin detail of a kind a label can be put on answers `labels` (`key`, `name`, `colour`, `assignedAt`) beside the record (users, orders, entries, form submissions, coupons, taxonomies, media, forms, spec forms, cases, posts), and every one of those admin lists takes `?label=<key>` (so does the list of case documents waiting for review). The filter narrows the list the operator already sees, so organisation and visibility rules are unchanged; a label that does not exist, or is kept for other operators, matches nothing, and is not shown on a detail either. Case documents and public profiles have no detail of their own, so nothing answers their labels but the marking writes.
2. **Found (checked):** src/services/labels/label.service.ts:279-299 — children and their marks go by cascade and are not counted in the audit row.
3. **Found (checked):** src/routes/admin/labels.routes.ts — `POST /admin/labels/` can answer 404 `label.parent_not_found` and does not declare it.
4. **Found (checked):** src/services/labels/label.service.ts:136 — the vocabulary of a thing used by orders, cases and users desks is gated on
   `content:manage`; their operators can apply what they cannot list.
5. No edit of a label: a spelling mistake costs every mark (checked).
6. Putting on and taking off leaves no trace (checked).
7. A restriction that loses its last person opens to everyone (checked: cascade on the operator row). It should close.
8. A name in one language only (checked).

Open questions: are labels ever meant to be seen by a customer? Should a child inherit its parent's restriction (it does not)?

## Operations told here

| Operation                                             | Journey | Scenario document                                                                                  |
| ----------------------------------------------------- | ------- | -------------------------------------------------------------------------------------------------- |
| `GET /admin/labels/`                                  | J1      | [scenario](../../endpoints/scenarios/admin-labels/GET_admin_labels.md)                             |
| `PATCH /admin/labels/{id}`                            | J1      | [scenario](../../endpoints/scenarios/admin-labels/PATCH_admin_labels_id.md)                        |
| `GET /admin/labels/records/{ownerType}/{ownerId}`     | J3      | [scenario](../../endpoints/scenarios/admin-labels/GET_admin_labels_records_ownerType_ownerId.md)   |
| `POST /admin/labels/`                                 | J1      | [scenario](../../endpoints/scenarios/admin-labels/POST_admin_labels.md)                            |
| `GET /admin/labels/{id}/operators`                    | J2      | [scenario](../../endpoints/scenarios/admin-labels/GET_admin_labels_id_operators.md)                |
| `PUT /admin/labels/{id}/operators`                    | J2      | [scenario](../../endpoints/scenarios/admin-labels/PUT_admin_labels_id_operators.md)                |
| `PUT /admin/labels/{key}/on/{ownerType}/{ownerId}`    | J3      | [scenario](../../endpoints/scenarios/admin-labels/PUT_admin_labels_key_on_ownerType_ownerId.md)    |
| `DELETE /admin/labels/{key}/on/{ownerType}/{ownerId}` | J3      | [scenario](../../endpoints/scenarios/admin-labels/DELETE_admin_labels_key_on_ownerType_ownerId.md) |
| `DELETE /admin/labels/{id}`                           | J4      | [scenario](../../endpoints/scenarios/admin-labels/DELETE_admin_labels_id.md)                       |
