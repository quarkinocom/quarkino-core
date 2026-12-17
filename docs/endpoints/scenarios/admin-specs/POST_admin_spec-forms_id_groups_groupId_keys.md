---
id: POST /admin/spec-forms/{id}/groups/{groupId}/keys
auth: admin
feature: "—"
test: test/endpoint/admin/spec-groups-and-keys.test.ts
dependsOn:
  - POST /admin/spec-forms/{id}/groups
settings: []
i18n: n/a
notes: "The 409 comes from @@unique([formId, key]) since W7.20, so a machine key is taken form-wide (#913). sortOrder is max + 1 under an advisory lock on the GROUP (#903). A GROUP key's members come from a field set — owned by test/integration/field-sets.test.ts."
---

# POST /admin/spec-forms/{id}/groups/{groupId}/keys — scenarios

- **Auth:** admin · **Permission:** `specs.create`
- **Depends on:** `POST /admin/spec-forms/{id}/groups`
- **Test:** `test/endpoint/admin/spec-groups-and-keys.test.ts`

## The type decides which of the other fields are real

`buildKeyWrite` is a per-type filter, and its rules are quiet rather than loud:

| Sent                      | On a `SELECT`/`MULTISELECT`                     | On anything else                          |
| ------------------------- | ----------------------------------------------- | ----------------------------------------- |
| `options: ["red","blue"]` | deduped and stored                              | **accepted, stored as `[]`**              |
| `options: []`             | `400 BAD_REQUEST` — a select needs at least one | stored as `[]`                            |
| `unit: "GB"`              | nulled                                          | kept only on `NUMBER`; nulled on the rest |

So `POST {key:"note", label:"Note", type:"TEXT", unit:"GB", options:["a"]}` is a 201 whose stored row
carries neither. That is deliberate — the source says so — and it is written down here because it is
the shape a client cannot tell apart from a bug: the request was accepted and the values are gone.
S5 asserts the drop rather than assuming it, so the day the rule changes the test says which way.

The `options: []` refusal is a **`400 BAD_REQUEST` without `details.fields`**, not a
`400 REQUEST_VALIDATION` — it is a service decision, not a schema one, and the two 400s are different
envelopes. S4 asserts the code, not just the status.

## The 409 is the unique constraint's, so it inherits the constraint's scope

`createSpecKeyForAdmin` catches a unique violation and re-throws it as a `ConflictError`. Since W7.20
the constraint is `@@unique([formId, key])` — per **form**. A second `ram` is a 409 wherever in the
form it is put, and a second _form_ may still call a key `ram`.

🔴 It used to be `@@unique([groupId, key])`. A second `ram` in a different group of the same form was
a **201**, and `GET /admin/field-metadata/spec/{formKey}` flattens the groups away — so that document
carried two fields under one `key`, in the flat list an admin form renderer is built from. That was
**#913**, and §6.10 took option A: the key is unique where the contract is flat. The alternative was
carrying the group onto the metadata field, which changes the shape of a document every panel already
reads to preserve a freedom nobody asked for.

The asymmetry that made the decision easy: a **field set** already refuses a duplicate member key and
names both positions (`test/integration/field-sets.test.ts`, AC 5). The same repository had decided
this question one surface across.

`spec_keys` carries a `form_id` for it, and the database — not the writer — keeps it honest:
`spec_groups` has `UNIQUE (id, form_id)` and the key's foreign key is the composite
`(group_id, form_id)`. The migration **refuses to run** on an instance that already holds a
cross-group duplicate, naming each one, rather than picking a winner.

## The sortOrder is a count, again

```ts
export async function createKey(groupId: string, data: …) {
  const sortOrder = await prisma.specKey.count({ where: { groupId } });   // ← was
```

Identical to `createGroup`, and identically wrong after a delete — **#903**. It is
`nextSortOrder(tx, tx.specKey, { groupId })` now, and the argument is in that endpoint's document.

The one thing that is not identical is the **scope**: a key's siblings are its group's keys, not its
form's. The advisory lock is keyed on `groupId`, so keys going into two different groups of one form
do not wait for each other. S9b fires six creates at each of two groups at once and asserts both come
out distinct — a lock keyed on the form would pass the distinctness half of that and quietly
serialise the whole template, which is why the scope is written down here rather than inferred.

## What this document does not test, and where it lives instead

A `GROUP` key takes its members from a named field set (`fieldSetKey`), and that whole contract —
identical validation across the content and spec surfaces, a member type the surface refuses named in
the refusal, a member gaining or losing values — is owned by
`test/integration/field-sets.test.ts` (M58 T58.4). Re-testing one of its rules here would give the
repository two tests of one rule that disagree the day the rule changes. S3 asserts only that a
`GROUP` key can be created through this endpoint at all, which is this endpoint's part of it.

## Not applicable

- **ownership**, **feature-gate**, **ratelimit**, **list**, **locale** — no per-actor scoping, no flag,
  no limiter, no collection; the key's translated label has its own endpoint.

## Scenarios

| #   | Given / When                                                                                               | Then                                                                                                                                                  | Class                       |
| --- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| S1  | A `NUMBER` key with a unit and a config                                                                    | 201; every field persists, `sortOrder: 0`, and the public sheet renders the cell                                                                      | `happy` · `round-trip`      |
| S2  | A `SELECT` key with two options                                                                            | 201; the options persist deduped and in order                                                                                                         | `happy` · `round-trip`      |
| S3  | A `GROUP` key naming a field set                                                                           | 201; the members are expanded onto the key's config (the set's own rules: `test/integration/field-sets.test.ts`)                                      | `happy`                     |
| S4  | A `SELECT` with `options: []`                                                                              | 400 `BAD_REQUEST` — no `details.fields`, it is a service refusal; nothing written                                                                     | `validation`                |
| S5  | `unit` and `options` on a `TEXT` key                                                                       | 201 and both are dropped — the stored row has `unit: null`, `options: []`                                                                             | `validation` · `round-trip` |
| S6  | `key: "Ram Size"`; then no `type`; then `type: "COLOUR"`                                                   | 400 `REQUEST_VALIDATION` each with `details.fields`; nothing written                                                                                  | `validation`                |
| S7  | The same machine key twice in one group                                                                    | 409 `CONFLICT`; the first key is unchanged and no second row exists                                                                                   | `conflict`                  |
| S8  | 🔴 The same machine key in **another group of the same form**                                              | **409** — the constraint is per form (#913); one row exists, and another FORM may still use the key                                                   | `conflict`                  |
| S9  | Keys 0,1,2 → delete the middle → create                                                                    | the new key is `3`; the three positions are distinct (#903)                                                                                           | `round-trip`                |
| S9b | 🔴 Six creates in parallel into each of two groups                                                         | six distinct positions **per group** — the lock is on the group, not the form (#903)                                                                  | `round-trip`                |
| S10 | 🔴 A group id belonging to **another form** (AC1)                                                          | 404; no key is created under either group                                                                                                             | `notfound`                  |
| S11 | A form id and a group id that name nothing                                                                 | 404 both, in the envelope, not 500                                                                                                                    | `notfound`                  |
| S12 | No cookie, then a garbage token                                                                            | 401 both; the group still has no keys                                                                                                                 | `unauth`                    |
| S13 | An admin holding `media:manage` only                                                                       | 403; the group still has no keys                                                                                                                      | `forbidden`                 |
| S14 | The 201 body                                                                                               | carries no `passwordHash`, `twoFactorSecret`, token or e-mail                                                                                         | `pii`                       |
| S15 | An operator of another organisation (a tenant) who holds the permission, writing a spec form, group or key | 403 `FORBIDDEN`, key `spec.forms_are_the_instances`; every row is unchanged. Acting in the root, or holding the permission with `:all_orgs`, succeeds | `forbidden`                 |
