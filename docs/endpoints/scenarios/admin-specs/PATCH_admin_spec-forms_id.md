---
id: PATCH /admin/spec-forms/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/spec-forms.test.ts
dependsOn:
  - POST /admin/spec-forms/
settings: []
i18n: error messages only
notes: "The key is immutable and the schema says so in a comment above itself. Deactivating a template does NOT detach it — the type keeps pointing at it and resolves nothing, which is the retirement path."
---

# PATCH /admin/spec-forms/{id} — scenarios

- **Auth:** admin · **Permission:** `specs.edit`
- **Depends on:** `POST /admin/spec-forms/`
- **Test:** `test/endpoint/admin/spec-forms.test.ts`

## The immutability is the schema's, and here it is documented there

`updateFormBodySchema` lists `name`, `description` and `isActive`, closes the object, and carries the
comment `// key is immutable after creation (type-config + term attach reference it).` A `key` in the
body is therefore a `400 REQUEST_VALIDATION` naming the field as unknown, not a silent no-op.

Worth stating explicitly because the sibling taxonomy endpoint has the same guarantee with **no**
comment anywhere near the schema, which is where a reader looks for it and does not find it. Here the
rule and its enforcement are in the same place.

## Deactivating a template is a retirement, not a detachment

`isActive: false` leaves every `contentType.config.specFormKey` and every `term.specFormId` pointing
at the form. What changes is that the resolver stops finding it: an entry of that type resolves **no**
form, and `PUT /admin/entries/{id}/specs` answers `400 spec.no_spec_form_applies_to_this`.

That is the interesting behaviour and it is the reason `DELETE` exists as a separate verb — an
operator who wants the template out of circulation without destroying anybody's values deactivates
it, and the values stay on the rows waiting for it to come back. The scenario asserts the whole arc:
deactivate, the entry's fill view goes empty, reactivate, the values are still there.

## 🔴 The `bustSpecForm` call on this endpoint guards nothing a caller can reach

Removing it leaves every scenario here **green**, and that is not a weak test — it is the wrong layer.

`getSpecSheetForEntry` resolves the form from the **database** before it ever consults the cache:

```ts
const form = await resolveEntrySpecForm(entryId, contentTypeId);
if (!form) return { formKey: null, groups: [] };
const structure = await loadFormStructure(form.key); // ← the cache lives in here
```

and `resolveEntrySpecForm` ends with `if (form?.isActive) return form;`. So a form that has been
deleted or deactivated fails the resolution gate, and the cached structure behind it is unreachable
whether or not it was busted. Sabotaging `resolveEntrySpecForm`'s `isActive` check, or the delete
itself, turns the scenarios red immediately.

`bustSpecForm` is load-bearing for the writes that change a form's **structure while it still
resolves** — the group and key endpoints of the sibling bundle, where
`test/integration/spec-public.test.ts` pins it. On the four form-level writes it is defence in depth.

Recorded rather than deleted: it costs one Redis call on a rare operation, and a future change that
made a retired form resolve would need it. But a test asserting "the cache was busted" here would be
asserting the wrong thing, and a reader deciding whether the call matters should not have to
re-derive this.

## Not applicable

- **ownership**, **feature-gate**, **ratelimit**, **list**, **pii**, **locale** — as for the create.
- **conflict** — the key cannot change, so nothing can collide.

## Scenarios

| #   | Given / When                                                                                               | Then                                                                                                                                                  | Class                       |
| --- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| S1  | `name` and `description` changed                                                                           | 200; both persist; `key` untouched                                                                                                                    | `happy` · `round-trip`      |
| S2  | A body carrying `key`                                                                                      | 400 `REQUEST_VALIDATION` naming `key`; the row is **unchanged in every field**                                                                        | `validation` · `round-trip` |
| S3  | `isActive: false` on an attached form                                                                      | 200; the entry's spec view resolves `formKey: null` and a spec write is refused                                                                       | `round-trip`                |
| S4  | `isActive: true` again                                                                                     | 200; the entry's stored values are still there and resolve again                                                                                      | `round-trip`                |
| S5  | An id that names nothing                                                                                   | 404                                                                                                                                                   | `notfound`                  |
| S6  | No cookie, then a garbage token                                                                            | 401 both; nothing changed                                                                                                                             | `unauth`                    |
| S7  | An admin holding `media:manage` only                                                                       | 403; nothing changed                                                                                                                                  | `forbidden`                 |
| S8  | An audit row after an edit                                                                                 | one `spec_form.update` event                                                                                                                          | `round-trip`                |
| S9  | An operator of another organisation (a tenant) who holds the permission, writing a spec form, group or key | 403 `FORBIDDEN`, key `spec.forms_are_the_instances`; every row is unchanged. Acting in the root, or holding the permission with `:all_orgs`, succeeds | `forbidden`                 |
