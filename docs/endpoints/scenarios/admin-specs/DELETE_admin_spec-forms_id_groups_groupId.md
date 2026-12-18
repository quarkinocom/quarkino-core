---
id: DELETE /admin/spec-forms/{id}/groups/{groupId}
auth: admin
feature: "—"
test: test/endpoint/admin/spec-groups-and-keys.test.ts
dependsOn:
  - POST /admin/spec-forms/{id}/groups
settings: []
i18n: n/a
notes: "Cascades keys → values, and prunes the group's id from every entry's disabledGroupIds AND its keys' ids from disabledKeyIds, in the same transaction (#885)."
---

# DELETE /admin/spec-forms/{id}/groups/{groupId} — scenarios

- **Auth:** admin · **Permission:** `specs.destroy`
- **Depends on:** `POST /admin/spec-forms/{id}/groups`
- **Test:** `test/endpoint/admin/spec-groups-and-keys.test.ts`

## What the cascade reaches, and the one column it cannot

`SpecKey.group` and `SpecValue.specKey` are both `onDelete: Cascade`, so removing a group takes its
keys and every entry's stored answers to those keys with it. S2 asserts all three levels, because a
204 says only that the request was accepted.

What the cascade cannot reach is `EntrySpec.disabledGroupIds` — a `String[]` column, not a relation.
The deleted group's id stays in it, and the next read of the entry's spec tab hands the client an id
that no longer names anything:

```
GET /admin/entries/{e}/specs   → 200, disabledGroupIds: ["<the deleted group>"]
PUT /admin/entries/{e}/specs   ← that exact body
   → 400 BAD_REQUEST "disabledGroupIds references an unknown group: <id>."
```

That was **#885**, filed from the sibling bundle against `DELETE /admin/spec-forms/{id}` and widened
from here: the group delete and the key delete are two more doors onto the same wreckage, and they are
the ones an author actually uses.

The reason it mattered more than a stale id sounds: an admin who opened an entry's spec tab and
pressed save **without touching anything** got a 400 naming an id the interface never showed them.

🔴 **A group delete reaches BOTH lists.** The obvious repair prunes `disabledGroupIds` and stops — and
an entry may have turned off one _key_ of a group somebody later deleted whole, so that key's id is
left behind and the round trip is still broken with the visible half of the fix in place. S6b is the
scenario that separates the two, and the sabotage that prunes only the group id fails it alone.

Pruned in the **same transaction** as the delete, and the key ids are read before it, because the
cascade removes the rows the query would have found.

## 204 is the only success, so the assertions live outside the response

There is no body to inspect. Everything this endpoint claims has to be read back — the group gone,
its keys gone, its values gone, the public sheet's section gone and its ETag changed. A test that
checked the status code alone would pass against a handler that did nothing at all.

## `specs.destroy` is not separately grantable

The route asks for `specs.destroy` and the create asks for `specs.create`, but the coarse capability
an admin role actually carries is `specs:manage`, which expands to all five. So "an admin who may edit
a template but not delete one" is not a role this instance can mint, and the forbidden scenario is
written with an admin holding a _different_ capability instead. That is the capability model's
decision, recorded here rather than tested for, because a test asserting the finer split would be
asserting something the role system does not offer.

## Not applicable

- **conflict** — deleting twice is a 404 the second time, which is the `notfound` row; there is no
  competing write to conflict with.
- **round-trip body** — 204 carries none; the round trip is the re-read.
- **pii** — no body.
- **ownership**, **feature-gate**, **ratelimit**, **list**, **locale**, **validation** — no per-actor
  scoping, no flag, no limiter, no collection, no locale and no request body to validate.

## Scenarios

| #   | Given / When                                                                                               | Then                                                                                                                                                  | Class                  |
| --- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| S1  | A group with no keys                                                                                       | 204; the row is gone                                                                                                                                  | `happy` · `round-trip` |
| S2  | 🔴 A group whose keys hold an entry's values                                                               | 204; group, keys and every `SpecValue` of those keys are gone; the entry's other groups' values survive                                               | `round-trip`           |
| S3  | The public sheet of a published entry afterwards                                                           | the section is absent and the ETag differs from before                                                                                                | `round-trip`           |
| S4  | 🔴 A group id belonging to **another form** (AC1)                                                          | 404; the other form's group is still there with its keys                                                                                              | `notfound`             |
| S5  | A group id that names nothing; then the same group deleted twice                                           | 404 both, in the envelope, not 500                                                                                                                    | `notfound`             |
| S6  | An entry that disabled the group, after the delete                                                         | the id is gone from `disabledGroupIds`, and the read's body round-trips through its own write (#885)                                                  | `round-trip`           |
| S6b | 🔴 An entry that disabled one KEY of the deleted group                                                     | that key's id is gone from `disabledKeyIds` too — pruning only the group id leaves the trip broken                                                    | `round-trip`           |
| S7  | No cookie, then a garbage token                                                                            | 401 both; the group is still there                                                                                                                    | `unauth`               |
| S8  | An admin holding `media:manage` only                                                                       | 403; the group is still there                                                                                                                         | `forbidden`            |
| S9  | An operator of another organisation (a tenant) who holds the permission, writing a spec form, group or key | 403 `FORBIDDEN`, key `spec.forms_are_the_instances`; every row is unchanged. Acting in the root, or holding the permission with `:all_orgs`, succeeds | `forbidden`            |
