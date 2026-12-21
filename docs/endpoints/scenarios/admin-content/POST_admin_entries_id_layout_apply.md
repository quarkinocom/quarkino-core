---
id: POST /admin/entries/{id}/layout/apply
auth: admin
feature: "—"
test: test/endpoint/admin/entry-layout.test.ts
dependsOn:
  - GET /admin/entries/{id}/rows
settings: []
i18n: n/a
notes: "Absent `mode` is a REFUSAL, not a default — both behaviours are defensible, which is exactly why neither may be the silent one. 🔴 #966: it resolves another organisation's entry."
---

# POST /admin/entries/{id}/layout/apply — scenarios

- **Auth:** admin · **Permission:** `content_types.edit` · **Feature:** none
- **Depends on:** `GET /admin/entries/{id}/rows`
- **Test:** `test/endpoint/admin/entry-layout.test.ts`

## A missing `mode` is a decision the caller has to make

D46.2, and the service's comment is the whole of it:

> Both append and replace are defensible, which is exactly why neither may be the silent one.

So applying a template to a page that already has blocks, with no `mode`, is refused with a keyed
error naming how many are in the way. It is the same refuse-then-confirm shape as deleting an
attached asset and as the two deletes on this router, and for the same reason: the destructive
reading and the harmless reading of one request are both plausible, so the request is incomplete
rather than ambiguous.

The response says what actually happened rather than leaving it to be inferred:

```
{ rowsCreated, blocksCreated, mode: "empty" | "append" | "replace", replacedRows, replacedBlocks }
```

`mode` in the response is not the `mode` in the request — an empty page applied to with no mode
answers `"empty"`, which is how a client tells "there was nothing to replace" from "you asked me to
replace and I did".

The delete of a `replace` and the copy happen in **one transaction**, and the copy takes every depth:
a template's rows nested under a container block are written under the copy of that block, so
`rowsCreated` and `blocksCreated` count the whole tree. A refusal part-way leaves the page as it was and
writes no audit row (F-182).

## A template is a copy, never a link

Applying takes a one-time copy of the structure and its default data. Editing the template
afterwards leaves pages built from it unchanged, which `test/integration/layout-templates.test.ts`
AC2 owns. That is the property that makes a template safe to edit, and it is worth knowing here
because the endpoint's name suggests otherwise.

## The refusal that comes first

`requireLayoutEnabledEntry` runs before the template is looked up, so a flat type is refused with
the layout switch message rather than with a template error. A template declaring a
`contentTypeId` is refused on any other type, naming the template's key.

## What is already covered elsewhere

`test/integration/layout-templates.test.ts` owns applying to an empty entry, the template edit not
propagating, the no-mode refusal naming what is in the way, `append` leaving the existing
composition where it was, `replace` discarding it and auditing what was destroyed, a template whose
default data is invalid being refused at save, and the not-applicable refusal. It also owns capture
and the seeded presets. This file asserts the wire contract and the status classes.

## Scenarios

| #   | Given / When                                             | Then                                                                    | Class        |
| --- | -------------------------------------------------------- | ----------------------------------------------------------------------- | ------------ |
| 1   | A template applied to an empty composition, no `mode`    | 200 with `mode: "empty"` and the created counts                         | `happy`      |
| 2   | `mode: "append"` over an existing composition            | 200; the existing rows keep their positions and the new ones follow     | `happy`      |
| 3   | Read back through `GET …/rows`                           | the template's shapes, in order, with their blocks                      | `round-trip` |
| 4   | 🔴 No `mode` over a composition that already has blocks  | 400 naming how many are in the way                                      | `validation` |
| 5   | The composition after that refusal                       | unchanged — the decision happens before anything is written             | `round-trip` |
| 6   | `mode: "banana"`                                         | 400 `REQUEST_VALIDATION` naming `mode` and the two allowed values       | `validation` |
| 7   | A body with no `templateId`                              | 400 `REQUEST_VALIDATION` naming it required                             | `validation` |
| 8   | A `templateId` no template has                           | 404 `NOT_FOUND` about the template                                      | `notfound`   |
| 9   | An unknown entry id                                      | 404 about the entry                                                     | `notfound`   |
| 10  | An entry whose type never turned layout on               | 400 naming the switch, ahead of any template lookup                     | `validation` |
| 11  | A template declaring a different content type            | 400 naming the template's key                                           | `validation` |
| 12  | No cookie, then a garbage token                          | 401 both times                                                          | `unauth`     |
| 13  | An admin without `content:manage`                        | 403 `FORBIDDEN`                                                         | `forbidden`  |
| 14  | 🔴 An editor acting in A applies a template to B's entry | **should** 404 about the entry; today the entry resolves — `skip`, #966 | `ownership`  |

**Not applicable.** `conflict` — the endpoint carries no version, and the `mode` refusal is the
guard against clobbering rather than an optimistic one. `list`, `locale`, `pii`, `ratelimit`,
`feature-gate`.
