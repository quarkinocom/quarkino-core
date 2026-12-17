---
id: POST /admin/spec-forms/{id}/groups
auth: admin
feature: "—"
test: test/endpoint/admin/spec-groups-and-keys.test.ts
dependsOn:
  - POST /admin/spec-forms/
settings: []
i18n: n/a
notes: "Appends a section to a template at max(sortOrder) + 1, under an advisory lock on the form so parallel creates do not tie (#903). No uniqueness of any kind — two groups may share a name."
---

# POST /admin/spec-forms/{id}/groups — scenarios

- **Auth:** admin · **Permission:** `specs.create`
- **Depends on:** `POST /admin/spec-forms/`
- **Test:** `test/endpoint/admin/spec-groups-and-keys.test.ts`

## A group is a section heading with an ordering, and nothing else

`SpecGroup` carries a name, an optional description, a `sortOrder` and an `isActive` flag. It has no
machine key, no unique constraint and no reference anybody holds — which is why the **conflict** class
does not apply here and why two groups called "Main" are a valid template rather than a mistake to
catch. Everything that identifies a group downstream is its cuid.

That absence is worth stating because it is the difference between this endpoint and its key sibling
one level down, where `@@unique([groupId, key])` makes the same request a 409.

## The sortOrder is a count, and a count is not a position

```ts
export async function createGroup(formId: string, data: …) {
  const sortOrder = await prisma.specGroup.count({ where: { formId } });   // ← was
```

With groups at 0, 1, 2, deleting the middle one left 0 and 2 — and the next create was handed **2** as
well. Two groups then shared a `sortOrder`, and their order was whatever the database returned for a
tie. `count()` is the number of siblings; the position wanted is one past the highest, and the two
agree exactly until the first delete. That was **#903**, with the same fault in `createKey` and in
both reorders.

It is `nextSortOrder(tx, tx.specGroup, { formId })` now — `max(sortOrder) + 1`, `0` for an empty form,
inside the transaction that creates. S7 is the scenario that separates the two arithmetics, and it is
the only one that can: before a delete they agree on every input.

🔴 **And `max + 1` alone was not enough.** Read-then-write is a check-then-act, and it was measured:
six parallel creates against one form produced `[0,0,0,0,4,5]`, because every aggregate that ran
before the first insert committed saw the same maximum. The helper takes a `pg_advisory_xact_lock` on
the sibling scope first — on the scope rather than on the form row, because the same helper serves
surfaces whose parent is `null`. S7b asserts it. A unique index on `(formId, sortOrder)` was the
alternative: it would refuse the total reorder, which renumbers row by row and collides with itself
half way through.

## The cache is busted on the form's key, not the group's id

`bustSpecForm(form.key)` clears `spec:v2:<formKey>`, the locale-independent structure skeleton. It is
keyed by the form because the whole assembled tree is one cache entry, so any group or key write
invalidates the entire template. The public sheet therefore shows a new group on the very next read —
S6 asserts that rather than trusting the call.

An **empty** group does not reach the public sheet. `getSpecSheetForEntry` ends its per-group loop with
`if (keys.length > 0) groups.push(…)`, so a heading with no keys — or one whose every key this entry
has disabled — is pruned rather than rendered as an empty section. A template author therefore sees
nothing on the live site until the first key is added, which makes S6 the sharper test of the two: the
section appears on the read _after_ the key, and a cache that was not busted would show neither.

## Not applicable

- **conflict** — no unique constraint and no natural key; duplicates are legal (see above).
- **ownership** — an admin surface with no per-actor scoping; the capability is the whole guard.
- **feature-gate**, **ratelimit**, **list**, **locale** — no flag, no limiter, not a collection, and the
  group's translated name is written through `PUT …/groups/{groupId}/translations/{locale}`.

## Scenarios

| #   | Given / When                                                                                               | Then                                                                                                                                                  | Class                  |
| --- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| S1  | `{name}` only                                                                                              | 201; the row persists with `description: null`, `isActive: true`, `sortOrder: 0`                                                                      | `happy` · `round-trip` |
| S2  | `{name, description, isActive: false}`                                                                     | 201; all three persist; the retired group is absent from the public sheet even with keys                                                              | `happy` · `round-trip` |
| S3  | Two groups created in turn                                                                                 | `sortOrder` 0 then 1, and the form detail lists them in that order                                                                                    | `round-trip`           |
| S4  | Two groups with the **same name**                                                                          | both 201 — no uniqueness exists at this level                                                                                                         | `happy`                |
| S5  | No `name`; then `name: ""`; then an undeclared property                                                    | 400 `REQUEST_VALIDATION` each, `details.fields` naming it; no row written                                                                             | `validation`           |
| S6  | A published entry's public sheet after a create, then after its first key                                  | the empty section is pruned; the section appears once it has a key, and the ETag differs                                                              | `round-trip`           |
| S7  | Groups 0,1,2 → delete the middle → create                                                                  | the new group is `3`; the three positions are distinct — `max + 1`, not `count()` (#903)                                                              | `round-trip`           |
| S7b | 🔴 Six creates fired in parallel at one form                                                               | six distinct positions; measured at `[0,0,0,0,4,5]` before the advisory lock (#903)                                                                   | `round-trip`           |
| S8  | A form id that names nothing                                                                               | 404 in the envelope, not 500; no row written                                                                                                          | `notfound`             |
| S9  | No cookie, then a garbage token                                                                            | 401 both; the form still has no groups                                                                                                                | `unauth`               |
| S10 | An admin holding `media:manage` only                                                                       | 403; the form still has no groups                                                                                                                     | `forbidden`            |
| S11 | The 201 body                                                                                               | carries no `passwordHash`, `twoFactorSecret`, token or e-mail                                                                                         | `pii`                  |
| S12 | An operator of another organisation (a tenant) who holds the permission, writing a spec form, group or key | 403 `FORBIDDEN`, key `spec.forms_are_the_instances`; every row is unchanged. Acting in the root, or holding the permission with `:all_orgs`, succeeds | `forbidden`            |
