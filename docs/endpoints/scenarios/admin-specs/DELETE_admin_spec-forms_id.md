---
id: DELETE /admin/spec-forms/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/spec-forms.test.ts
dependsOn:
  - POST /admin/spec-forms/
settings: []
i18n: error messages only
notes: "Cascades groups→keys→values, set-nulls the entry's form reference, and PRUNES the entry's disable lists in the same transaction — no foreign key reaches inside a String[] (#885)."
---

# DELETE /admin/spec-forms/{id} — scenarios

- **Auth:** admin · **Permission:** `specs.destroy`
- **Depends on:** `POST /admin/spec-forms/`
- **Test:** `test/endpoint/admin/spec-forms.test.ts`

## The bundle's AC1 asks which rule this follows, and the answer is a mixture

The criterion is that deleting a form attached to a type with entries holding values _is refused or
cascaded per contract — never leaving values that resolve to no key_. What actually happens is three
different things at once, and the mixture is the contract:

| Row                                            | On a form delete                  |
| ---------------------------------------------- | --------------------------------- |
| `SpecGroup`, `SpecKey`                         | cascade with the form             |
| `SpecValue`                                    | cascades with its key             |
| `EntrySpec.specFormId`                         | set to `null`                     |
| `Entry`                                        | untouched                         |
| `EntrySpec.disabledGroupIds`, `disabledKeyIds` | **left pointing at deleted rows** |

The criterion's own words are satisfied: no `SpecValue` survives to resolve to a missing key, because
the values go with the keys. The entry keeps existing and its fill view degrades to
`formKey: null, form: null, values: {}`, which is the correct answer for a piece whose template has
been withdrawn.

## The half the criterion does not name is where the defect is

The two disable lists are `String[]` columns, so no foreign key prunes them and nothing else does
either. After the delete they still name the deleted group and key — and `PUT /admin/entries/{id}/specs`
rejects a disabled id that is not in the resolved form. So the entry's spec read returns a payload
its own write refuses, and the entry cannot be saved from the panel until the client strips ids it
never added.

That was **#885**, with the same trap reachable from the group and key deletes in the sibling bundle.
The delete prunes both lists now, in the **same transaction** as the delete — so the question the task
asked ("what happens if the prune fails after the delete committed") has no answer worth writing,
because it cannot.

🔴 **The ids are read BEFORE the delete.** The cascade removes the very rows a query would have found,
so reading afterwards prunes nothing and looks exactly like working.

**The membership check is not weakened.** A genuinely unknown id sent by a client is still a 400 —
that is the cheap alternative this decision rejected, and it would have traded a real client-error
check for the convenience of not pruning.

🔴 **The round trip after a FORM delete is a different claim from the one after a group or key
delete**, and conflating them nearly changed a deliberate contract. There is no form any more, so the
read answers `formKey: null` and the write refuses — but it refuses for the FORM reason, which the read
stated in the same breath, rather than naming a stale id the read had just handed over. S8 asserts
exactly that distinction.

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

- **validation** — no body.
- **conflict** — nothing blocks the delete; a template in use is deleted along with its use.
- **feature-gate**, **ratelimit**, **list**, **pii**, **locale** — no flag, no limiter, not a
  collection, no user, error messages only.

## Scenarios

| #   | Given / When                                                                                               | Then                                                                                                                                                  | Class                  |
| --- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| S1  | A form attached to a type whose entry holds two values                                                     | 204; groups, keys and **values** all gone; `EntrySpec.specFormId` null; the entry still there                                                         | `happy` · `round-trip` |
| S2  | The entry's spec view afterwards                                                                           | 200 with `formKey: null`, `form: null`, `values: {}` — a withdrawn template is not a 500                                                              | `round-trip`           |
| S3  | The public spec sheet of that entry afterwards                                                             | `formKey: null` and no groups, immediately — the resolution gate in front of the cache is what makes it so                                            | `round-trip`           |
| S4  | An id that names nothing                                                                                   | 404 `spec.spec_form_not_found`                                                                                                                        | `notfound`             |
| S5  | The same id deleted again                                                                                  | 404 — the first delete is the one that succeeded                                                                                                      | `notfound`             |
| S6  | No cookie, then a garbage token                                                                            | 401 both; the form survives with its keys                                                                                                             | `unauth`               |
| S7  | An admin holding `media:manage` only                                                                       | 403; the form survives with its keys                                                                                                                  | `forbidden`            |
| S8  | An entry that had a group and a key disabled                                                               | both lists are pruned; the read says `formKey: null` and the write refuses for the missing FORM, not for a stale id (#885)                            | `round-trip`           |
| S9  | An operator of another organisation (a tenant) who holds the permission, writing a spec form, group or key | 403 `FORBIDDEN`, key `spec.forms_are_the_instances`; every row is unchanged. Acting in the root, or holding the permission with `:all_orgs`, succeeds | `forbidden`            |
