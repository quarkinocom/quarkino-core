---
id: PATCH /admin/spec-forms/{id}/groups/{groupId}
auth: admin
feature: "—"
test: test/endpoint/admin/spec-groups-and-keys.test.ts
dependsOn:
  - POST /admin/spec-forms/{id}/groups
settings: []
i18n: n/a
notes: "The wrong-parent 404 is the whole point (AC1). The 200 body carries the group's real keys (#912, repaired in W7.12)."
---

# PATCH /admin/spec-forms/{id}/groups/{groupId} — scenarios

- **Auth:** admin · **Permission:** `specs.edit`
- **Depends on:** `POST /admin/spec-forms/{id}/groups`
- **Test:** `test/endpoint/admin/spec-groups-and-keys.test.ts`

## Two ids, and only one of them is checked by a route param

The URL names a form **and** a group, and nothing about a cuid says which form it belongs to. The
guard is `loadGroupInForm(formId, groupId)`, a scoped read that 404s when the group exists but hangs
off another form. That is the bundle's AC1 and it is the reason this document seeds **two** forms: a
scoping test with one form proves nothing, because the wrong-parent case cannot be constructed.

S6 therefore does not stop at the 404. It reads the victim row back and asserts it still carries its
original name — a 404 returned _after_ the write would look identical from the response alone.

## The response used to tell the truth about the name and a lie about the contents

```ts
const group = await updateGroup(groupId, input);
return toSpecGroupDTO({ ...group, keys: [] }); // <- #912
```

`keys` is in `specGroupSchema.required`, so it was not omitted — the 200 body positively asserted the
group was empty, whatever it held. `{ keys: [] }` is correct one function above in
`createSpecGroupForAdmin`, where a group genuinely has none, and was carried into the update path
where it is a lie. A client merging the 200 into its store to apply an optimistic rename emptied the
group in its own view until something forced a reload.

Repaired in **W7.12** by re-reading the assembled form, which is what the sibling returning this same
schema, `reorderSpecKeysForAdmin`, already did. S3 creates **three** keys before patching: an empty
group passes either way, so a fixture without keys cannot tell the repair from the defect, and three
also catches a re-read that loses the order.

## Deactivating is not deleting

`isActive: false` retires the section: the assembled read for the public sheet loads active groups
only, so the heading and its keys leave the live page while every stored `SpecValue` remains. That is
the reversible half of the pair `DELETE …/groups/{groupId}` completes irreversibly, and S4 asserts
both directions — off, then on again, with the values intact.

## Not applicable

- **conflict** — no unique constraint on a group; a rename to an existing name is legal.
- **ownership**, **feature-gate**, **ratelimit**, **list** — an admin surface with no per-actor scoping,
  no flag, no limiter and no collection.
- **locale** — the translated name is written through the group's own translation endpoint.

## Scenarios

| #   | Given / When                                                                                               | Then                                                                                                                                                  | Class                  |
| --- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| S1  | `{name}` on a group                                                                                        | 200; the row's name changes and `description`/`sortOrder`/`isActive` do not                                                                           | `happy` · `round-trip` |
| S2  | `{description: null}`                                                                                      | 200; the description is cleared, the name untouched                                                                                                   | `happy` · `round-trip` |
| S3  | A group holding three keys, renamed                                                                        | 200 with all three keys in order (#912), and the re-read agrees                                                                                       | `round-trip`           |
| S4  | `isActive: false`, then `true` again                                                                       | the public sheet loses the section then regains it; every `SpecValue` survives                                                                        | `round-trip`           |
| S5  | `name: ""`; then an undeclared property                                                                    | 400 `REQUEST_VALIDATION` each with `details.fields`; the row unchanged                                                                                | `validation`           |
| S6  | 🔴 A group id belonging to **another form** (AC1)                                                          | 404; the other form's group still carries its original name                                                                                           | `notfound`             |
| S7  | A group id that names nothing; then a form id that names nothing                                           | 404 both, in the envelope, not 500                                                                                                                    | `notfound`             |
| S8  | An empty body `{}`                                                                                         | 400, and nothing changes (#1058)                                                                                                                      | `validation`           |
| S9  | No cookie, then a garbage token                                                                            | 401 both; the row unchanged                                                                                                                           | `unauth`               |
| S10 | An admin holding `media:manage` only                                                                       | 403; the row unchanged                                                                                                                                | `forbidden`            |
| S11 | The 200 body                                                                                               | carries no `passwordHash`, `twoFactorSecret`, token or e-mail                                                                                         | `pii`                  |
| S12 | An operator of another organisation (a tenant) who holds the permission, writing a spec form, group or key | 403 `FORBIDDEN`, key `spec.forms_are_the_instances`; every row is unchanged. Acting in the root, or holding the permission with `:all_orgs`, succeeds | `forbidden`            |
