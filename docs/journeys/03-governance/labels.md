# Labels

Labels are the back office's own marks: "VIP", "call before shipping", "legal review". They are for operators and never shown to
customers by this surface. One vocabulary serves the whole instance, some of it may be kept for some operators, and any of thirteen kinds of
record may carry it.

## Who, and what must be true first

- **Making, renaming or deleting a label is only for an operator who speaks for the instance (#222):** acting in its own organisation, or holding the permission for every one. Anyone else is 403 `organization.instance_only`; reading stays open.
- **Reading the vocabulary** is open to any operator who holds the capability of a desk labels go on (the owner types below), or
  `content:manage`. **Changing it** (make, rename, delete, restrict) is gated on the **entries** resource: `content:manage`.
  Otherwise 403 `admin.missing_capability_resource`.
- **Putting one on a record** is gated on that record's resource: users, orders, entries, submissions, coupons, taxonomies, media, forms,
  specs, cases, case documents, user content, public profiles.
- **Who may use a label is the instance's to say (#222):** the list names operators of every organisation, so an operator of one organisation gets 403 `label.operators_instance_only` for reading it and for changing it. They still put on and take off what they may.
- A label says which kinds it may be put on (`applicableOwnerTypes`; none named means any) and who may use it (an empty list of
  operators means everyone).
- Two levels at most: a label and its children.
- Labels are instance-wide; the record they are put on is checked in the acting organisation.
- A label on an account (`users`) is for an operator who speaks for the instance; to anyone else the record is 404 ([D-013](../../decisions/D-013-whose-people-an-operator-sees.md)).

## The map

```mermaid
flowchart TD
  L["GET /admin/labels/"] --> C["POST: key, name, colour, kinds, parent"]
  L --> O["GET and PUT operators"]
  O -->|"I left myself out"| X1["Still listed, canApply false"]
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

1. → `GET /admin/labels/` (`ownerType` keeps the ones a kind of record may carry; `ownerTypes` in the answer lists the kinds) → every label, paged, each with `canApply` (whether this operator may put it on a record; a label kept for others is listed with `false`), its `displayName` and `translations`.
2. _New_: key (lower snake case), name, colour, description, which kinds, order, parent → `POST /admin/labels/` → 201.
3. _Rename_, or name it in other languages → `PATCH /admin/labels/{id}` with `name` and/or `translations` (locale → `{ name }`)
   → 200 with the label as J1 lists it. The key never changes.

**Result.** It can be put on, and is shown by its name in the reader's language (`displayName`).

**If, and else.**

| What is different                       | Answer                                                                             | What they see                        | What next                                                     |
| --------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------- |
| None yet                                | 200, empty                                                                         | "No labels"                          | Make one                                                      |
| They work on orders and not on content  | 200 to the list; 403 `admin.missing_capability_resource` to make, rename or delete | The list, read only                  | Ask an operator with `content:manage` to make one             |
| Key "VIP client"                        | 422 `label.key_must_be_snake_case`                                                 | The key marked                       | `vip_client`                                                  |
| A kind that does not exist              | 422 `label.unknown_owner_type`                                                     | —                                    | A client fault                                                |
| The parent is gone                      | 404 `label.parent_not_found`                                                       | The choice marked                    | Reload                                                        |
| The parent is itself a child            | 409 `label.too_deep`                                                               | "Two levels at most"                 | Choose its parent                                             |
| The key is taken                        | 409 `label.key_exists`                                                             | "Already exists"                     | Another key; the list shows every label, a restricted one too |
| Second click                            | 409 `label.key_exists`                                                             | An error over a success              | Reload                                                        |
| A mistake in the name                   | 200 to `PATCH`                                                                     | The new name; every mark stays       | —                                                             |
| A translation in a language that is off | 422 `locale.not_enabled`                                                           | The language marked; nothing written | Switch the language on (04-instance), or drop it              |

**What else changes.** Audit `label.write`, operation `create`, or `update` with the name before and after and the languages
translated. **Order and time.** A rename: last writer wins. **Can it be taken back.** J4; a rename by another rename.

### J2. Keep a label for some people

**Where they are.** A label's row.

1. → `GET /admin/labels/{id}/operators` → the ids; none means everyone.
2. Choose people (02-people's list) → `PUT /admin/labels/{id}/operators` with the **whole** set → 200.

**Result.** Others still see it in J1, with `canApply: false`, and cannot put it on or take it off: 403 `label.not_yours_to_use`.
It is still listed by `GET /admin/labels/records/{ownerType}/{ownerId}` (J3), and left out of the `labels` of a record's admin
detail for those not on the list (Found 9).

**If, and else.**

| What is different                  | Answer                       | What they see                                    | What next                                      |
| ---------------------------------- | ---------------------------- | ------------------------------------------------ | ---------------------------------------------- |
| A customer among them              | 422 `label.unknown_operator` | "One of those accounts is not an administrator"  | Remove it                                      |
| The label is gone                  | 404 `label.not_found`        | Reload                                           | —                                              |
| They left themselves out           | 200                          | The label stays in their list, `canApply: false` | Put themselves back by the same two operations |
| The last named operator was erased | —                            | The list becomes empty, which means everyone     | The restriction is gone without a word         |
| Two people at once                 | 200, 200                     | The last set wins                                | —                                              |

**What else changes.** Audit, operation `set_operators`, with ids. **Order and time.** Asked at every put and take.
**Can it be taken back.** By another set; an empty one gives it to all.

### J3. Put a label on a record, take it off

**Where they are.** A record's page, or a row's menu.

1. The record's chips → `GET /admin/labels/records/{ownerType}/{ownerId}` → each label on it with `key`, `name`, `displayName`,
   `colour`, `assignedAt` and `canApply` (gated as putting one on; 404 `label.owner_not_found` outside the acting organisation).
2. Pick → `PUT /admin/labels/{key}/on/{ownerType}/{ownerId}` → 200 with the labels the record now has (key, name, colour, when).
3. The cross on a chip → `DELETE /admin/labels/{key}/on/{ownerType}/{ownerId}` → 200, the same shape.

**Result.** The chip is there, or not. Both may be repeated without harm.

**If, and else.**

| What is different                             | Answer                                       | What they see                                                                           | What next                                                                               |
| --------------------------------------------- | -------------------------------------------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Unknown kind                                  | 400 `admin.unknown_resource`                 | A client fault                                                                          | —                                                                                       |
| Not their kind of record                      | 403 `admin.missing_capability_resource`      | No control                                                                              | —                                                                                       |
| The record is gone, or another organisation's | 404 `label.owner_not_found`                  | Reload                                                                                  | —                                                                                       |
| The label is gone                             | 404 `label.not_found`                        | Reload the choices                                                                      | —                                                                                       |
| Not for this kind                             | 422 `label.not_applicable_to`                | Should not have been offered                                                            | Filter by `applicableOwnerTypes`                                                        |
| Kept for others                               | 403 `label.not_yours_to_use`, taking off too | A chip with a cross that refuses                                                        | Compare with their own J1 before drawing the cross                                      |
| Page opened just now                          | 200, `labels` beside the record              | The chips the operator may use; the records read adds the others with `canApply: false` | A list narrows by `?label=<key>`                                                        |
| Second click, lost answer                     | 200                                          | —                                                                                       | Press again: harmless                                                                   |
| Forty orders at once                          | —                                            | —                                                                                       | [Bulk](bulk-actions.md): `apply_label`, `remove_label` on entries, orders, users, cases |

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

**What else changes.** Audit `label.write`, operation `delete`, with `assignmentsRemoved` (the marks of the whole tree) and
`childrenRemoved`. Its names in other languages go with it.

**Order and time.** A bulk apply in progress starts to fail row by row with `label.not_found`.

**Can it be taken back.** No.

## Seen as a product

1. **Fixed (F-230):** a record's labels are read back and searched. Every admin detail of a kind a label can be put on answers `labels` (`key`, `name`, `colour`, `assignedAt`) beside the record (users, orders, entries, form submissions, coupons, taxonomies, media, forms, spec forms, cases, posts), and every one of those admin lists takes `?label=<key>` (so does the list of case documents waiting for review). The filter narrows the list the operator already sees, so organisation and visibility rules are unchanged; a label that does not exist, or is kept for other operators, matches nothing, and is not shown on a detail either. Case documents and public profiles have no detail of their own; their labels are read by `GET /admin/labels/records/{ownerType}/{ownerId}`, as any record's are.
2. **Fixed (F-297):** `deleteLabel` walks the label's tree before the cascade, and the audit row's `assignmentsRemoved` counts the marks
   of the whole tree and `childrenRemoved` the labels that went with it (`src/services/labels/label.service.ts`).
3. **Fixed (F-589):** `POST /admin/labels/` declares the 404 `label.parent_not_found` it answers (`src/routes/admin/labels.routes.ts`).
4. **Fixed (F-298):** `assertMayListLabels` (`src/services/labels/label.service.ts`) lets any operator holding the capability of a desk
   labels go on read the list; making, renaming, restricting and deleting stay on `content:manage`.
5. A label can be renamed and named in other languages (`PATCH /admin/labels/{id}`), keeping its marks; its key cannot change (checked).
6. Putting on and taking off leaves no trace (checked).
7. A restriction that loses its last person opens to everyone (checked: cascade on the operator row). It should close.
8. A name can be given per language (`translations`); a language that is off is refused (checked).
9. **Found:** src/services/labels/label.service.ts:644 (`labelsVisibleOn`, the `labels` of every admin detail) leaves out a label
   kept for other operators, while `labelsOnRecord` at :588 (`GET /admin/labels/records/{ownerType}/{ownerId}`) and the list
   show it with `canApply: false`. The same record shows two sets of chips depending on which call drew them.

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
