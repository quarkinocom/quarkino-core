---
id: PATCH /admin/spec-forms/{id}/groups/{groupId}/keys/reorder
auth: admin
feature: "—"
test: test/endpoint/admin/spec-groups-and-keys.test.ts
dependsOn:
  - POST /admin/spec-forms/{id}/groups/{groupId}/keys
settings: []
i18n: n/a
notes: "Total since #975, like the group reorder one level up, and with a second parent to get wrong (#903). Unlike PATCH on a group, this one re-reads and answers with the group's real keys."
---

# PATCH /admin/spec-forms/{id}/groups/{groupId}/keys/reorder — scenarios

- **Auth:** admin · **Permission:** `specs.edit`
- **Depends on:** `POST /admin/spec-forms/{id}/groups/{groupId}/keys`
- **Test:** `test/endpoint/admin/spec-groups-and-keys.test.ts`

## Three ids in the URL, two of which can be somebody else's

`loadForm(formId)`, then `loadGroupInForm(formId, groupId)`, then the membership check over the group's
keys. A key of another group in the array is a `400 BAD_REQUEST`; a **group** of another form in the
URL is a `404` — the same id being wrong in two places produces two different statuses, which is
correct (one is a bad request body, one is a missing resource) and is the sort of thing a test suite
finds inconsistent unless it is written down.

The literal/parameter competition is the group reorder's, one level down: `/keys/reorder` against
`/keys/:keyId`. The two are told apart by their bodies: `{"label":"x"}` is **valid** for
`updateKeyBodySchema` and undeclared for `reorderBodySchema`, so it is a 400 naming `orderedIds` if
the reorder route holds the path and a 404 for a key called `reorder` if it does not. S8 asserts the
400, and S1's success is the same proof from the other side.

## Membership again, completeness again missing

```ts
const owned = new Set(group?.keys.map((k) => k.id));
if (orderedIds.some((id) => !owned.has(id))) throw new BadRequestError(…);
await reorderKeys(groupId, orderedIds);
```

Identical in shape to `reorderSpecGroupsForAdmin` and, until #903, identical in what it did not check:
a subset renumbered only what it named, and a duplicated id was accepted with the last position
winning. Both are 400 now, through the same `assertPermutation`, with this surface's own message key
(`spec.all_ids_must_be_keys_of`) — the guard is shared, the wording is not, because "sibling" means
something different on a form, a menu and a taxonomy.

`reorderKeys` is a `$transaction` of `updateMany`, so the array's own writes land together — atomic
within the array, and silent about everything outside it.

## What this endpoint returns, and why that is worth a row

`reorderSpecKeysForAdmin` re-reads through `findAssembledFormById` and answers with the group and its
**real** keys in their new order. Its sibling `PATCH …/groups/{groupId}` answers with `keys: []`
whatever the group holds (#912). Two endpoints, one response schema, two different truths — so S1
asserts the returned order as well as the stored one, and the group document asserts the opposite. If
#912 is repaired, this row is the shape the repair should match.

## AC3, from the public side

The sheet renders the group's cells in the new order and its ETag changes. Asserted on a published
entry, comparing the header before and against after rather than pinning a digest.

## Not applicable

- **conflict** — a repeated identical reorder is the same state.
- **ownership**, **feature-gate**, **ratelimit**, **list**, **locale** — no per-actor scoping, no flag,
  no limiter, no collection, no locale.

## Scenarios

| #   | Given / When                                                                                               | Then                                                                                                                                                  | Class                  |
| --- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| S1  | Three keys, sent reversed                                                                                  | 200; the stored `sortOrder` **and** the returned `group.keys` are both in the new order                                                               | `happy` · `round-trip` |
| S2  | 🔴 The public sheet of a published entry afterwards                                                        | the cells render in the new order and the ETag differs (AC3)                                                                                          | `round-trip`           |
| S3  | A second group's keys                                                                                      | untouched — reordering one group renumbers nothing in its sibling                                                                                     | `round-trip`           |
| S4  | `orderedIds: []`; then an undeclared property                                                              | 400 `REQUEST_VALIDATION` with `details.fields.orderedIds`; nothing moves                                                                              | `validation`           |
| S5  | 🔴 A key of **another group of the same form** in the array (AC1)                                          | 400 `BAD_REQUEST` "All ids must be keys of this group."; neither group moved                                                                          | `validation`           |
| S6  | A subset of a three-key group                                                                              | 400; the three positions are still distinct afterwards (#903)                                                                                         | `round-trip`           |
| S7  | The same id twice                                                                                          | 400 — the row a size-plus-membership guard accepts (#903)                                                                                             | `validation`           |
| S8  | 🔴 `{"label":"x"}` sent to this URL — a body the key update would accept                                   | 400 naming `orderedIds`, **not** a 404 — the reorder route holds the path                                                                             | `validation`           |
| S9  | 🔴 A group id belonging to **another form** (AC1); then ids that name nothing                              | 404 each, in the envelope, not 500                                                                                                                    | `notfound`             |
| S10 | No cookie, then a garbage token                                                                            | 401 both; the order unchanged                                                                                                                         | `unauth`               |
| S11 | An admin holding `media:manage` only                                                                       | 403; the order unchanged                                                                                                                              | `forbidden`            |
| S12 | The 200 body                                                                                               | carries no `passwordHash`, token or e-mail                                                                                                            | `pii`                  |
| S13 | An operator of another organisation (a tenant) who holds the permission, writing a spec form, group or key | 403 `FORBIDDEN`, key `spec.forms_are_the_instances`; every row is unchanged. Acting in the root, or holding the permission with `:all_orgs`, succeeds | `forbidden`            |
