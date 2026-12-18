---
id: DELETE /admin/spec-forms/{id}/groups/{groupId}/keys/{keyId}
auth: admin
feature: "—"
test: test/endpoint/admin/spec-groups-and-keys.test.ts
dependsOn:
  - POST /admin/spec-forms/{id}/groups/{groupId}/keys
settings: []
i18n: n/a
notes: "Cascades the key's SpecValues and prunes its id from every entry's disabledKeyIds in the same transaction (#885). Deactivating is the reversible alternative and keeps the values."
---

# DELETE /admin/spec-forms/{id}/groups/{groupId}/keys/{keyId} — scenarios

- **Auth:** admin · **Permission:** `specs.destroy`
- **Depends on:** `POST /admin/spec-forms/{id}/groups/{groupId}/keys`
- **Test:** `test/endpoint/admin/spec-groups-and-keys.test.ts`

## Deleting a key destroys every entry's answer to it

`SpecValue.specKey` is `onDelete: Cascade`, so one 204 here removes the stored answer from every entry
of every content type that resolves this form. There is no soft delete, no tombstone and no undo: the
values are gone before the response is written.

`PATCH …/keys/{keyId} {"isActive": false}` is the reversible alternative — the cell leaves the public
sheet and the values stay — and the pair is the actual contract an author needs to know. S1 and S2
assert the two halves against each other, because "retire" and "delete" reading the same on the screen
is how the wrong one gets pressed.

## And the id it leaves behind

Like the group delete, the cascade cannot reach `EntrySpec.disabledKeyIds` — a `String[]` column with
no relation to follow. The deleted key's id stays in it, `GET /admin/entries/{e}/specs` echoes it, and
`PUT` of that same body is refused:

```
400 BAD_REQUEST "disabledKeyIds references an unknown key: <the deleted key>."
```

That was **#885**, filed against the form delete and widened from this bundle with the group and key
deletes. The id is pruned from every entry's list in the same transaction as the delete, so the read's
body round-trips through its own write again.

One statement, not one per id: `&&` selects the rows that overlap and the `unnest` rebuild drops every
departing id at once — the work is proportional to the entries that actually disabled something.

## 204 again, so the assertions are all re-reads

No body. The key gone, its values gone, the sibling keys' values untouched, the public sheet's cell
gone and its ETag changed — all read back. S3's sibling assertion is the one that catches a cascade
configured one level too wide.

## Not applicable

- **conflict** — a second delete is the `notfound` row.
- **round-trip body** and **pii** — 204 carries none.
- **validation** — no request body.
- **ownership**, **feature-gate**, **ratelimit**, **list**, **locale** — no per-actor scoping, no flag,
  no limiter, no collection, no locale.

## Scenarios

| #   | Given / When                                                                                               | Then                                                                                                                                                  | Class                  |
| --- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| S1  | 🔴 A key whose entries hold values                                                                         | 204; the key and every `SpecValue` of it are gone                                                                                                     | `happy` · `round-trip` |
| S2  | A sibling key in the same group                                                                            | untouched — its row and its stored values both survive the delete                                                                                     | `round-trip`           |
| S3  | The public sheet of a published entry afterwards                                                           | the cell is absent, its group remains, and the ETag differs                                                                                           | `round-trip`           |
| S4  | 🔴 A key id belonging to **another group** (AC1)                                                           | 404; the other group's key and its values are still there                                                                                             | `notfound`             |
| S5  | A key id that names nothing; then the same key deleted twice                                               | 404 both, in the envelope, not 500                                                                                                                    | `notfound`             |
| S6  | An entry that disabled the key, after the delete                                                           | the id is gone from `disabledKeyIds`, and the read's body round-trips through its own write (#885)                                                    | `round-trip`           |
| S7  | No cookie, then a garbage token                                                                            | 401 both; the key is still there                                                                                                                      | `unauth`               |
| S8  | An admin holding `media:manage` only                                                                       | 403; the key is still there                                                                                                                           | `forbidden`            |
| S9  | An operator of another organisation (a tenant) who holds the permission, writing a spec form, group or key | 403 `FORBIDDEN`, key `spec.forms_are_the_instances`; every row is unchanged. Acting in the root, or holding the permission with `:all_orgs`, succeeds | `forbidden`            |
