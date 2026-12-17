---
id: POST /admin/entries/{id}/rows/copy
auth: admin
feature: "—"
test: test/endpoint/admin/entry-layout.test.ts
dependsOn:
  - GET /admin/entries/{id}/rows
settings: []
i18n: n/a
notes: "The one route on this router that narrows by organisation, and the control that makes #966 a defect rather than a design. Destination checked FIRST, so a caller who may not write here learns nothing about the source."
---

# POST /admin/entries/{id}/rows/copy — scenarios

- **Auth:** admin · **Permission:** `content_types.edit` · **Feature:** none
- **Depends on:** `GET /admin/entries/{id}/rows`
- **Test:** `test/endpoint/admin/entry-layout.test.ts`

## The route that does it properly

Every other route on this router resolves its entry through `requireEntry`, which is
`findEntryById(entryId)` with no viewer and no organisation. This one, added later (M52 T52.9),
takes both:

```ts
const result = await copyRowToEntry(request.params.id, request.body, {
  id: admin.id,
  organizationId: admin.organization?.id ?? ROOT_ORGANIZATION_ID,
  orgScope: orgScopeFor(admin.capabilities, "content_types.edit"),
  viewer: viewerForAdmin(admin),
});
```

and its `reachable()` applies **both** rules, saying why they are two and not one: organisation
narrowing and per-entry visibility are different questions and a caller can fail either. Measured,
an editor acting in one organisation asking for another's entry as the destination gets
`404 "Entry not found."` — the correct answer.

That is why #966 is filed as a defect rather than as a design question. The rule is not unknown to
this file; it is applied on one of seven routes.

## Order of checks is the disclosure control

The destination is resolved before the source is even looked for:

> A caller who may not write here learns nothing about the source at all — not even that it was
> looked for.

And when the source is unreachable, "no such row" and "a row on a page you may not read" are the
same answer. Both halves are tested in `test/integration/layout-row-copy.test.ts`'s AC5 block, in
both directions, and this file does not restate them — it is the clearest existing example in the
repository of a refusal ordered for disclosure rather than for convenience.

## The version's two spellings

`copyRowBodySchema.version` declares `format: "date-time"`, so a malformed version is a
`400 REQUEST_VALIDATION` naming the field. The reorder's `expectedVersion` next door is a bounded
string with no format, so its malformed case reaches the service — and since #968 it answers
`layout.version_invalid` there, naming the value. Same value, two spellings, two different refusals;
worth knowing when reading a client that talks to both.

The service's own `layout.version_invalid` throw here sits behind the schema and cannot be reached
today. It is kept rather than deleted, and it carries its `{value}` now: a guard whose message would
render as _"“{value}” is not a version…"_ the day the schema relaxes is a guard that was never
finished, and finishing it cost one parameter.

## What is already covered elsewhere

`test/integration/layout-row-copy.test.ts` is thorough and owns nine acceptance criteria: the deep
copy and the untouched source, editing the copy leaving the source byte-identical, the requested
position and the empty page, the source's `sortOrder` never carried across, both directions of the
cross-actor refusal, the nesting cap, a non-container destination, a retired block type, the audit
recording the source, and two concurrent copies both landing. This file asserts the wire contract
and the status classes only.

## 🔒 A copied row keeps its visibility (F-052)

A block's `requiresEntitlement`, `visibleFrom` and `visibleUntil` travel with the copy. They used to
be dropped, so a members-only or scheduled block was public on the destination page. Proved in
`test/integration/layout-row-copy.test.ts`.

## Scenarios

| #   | Given / When                                                                       | Then                                                                              | Class        |
| --- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------ |
| 1   | A row copied from another page of the same tenant                                  | 201 `{ rowId, rowsCreated, blocksCreated }`                                       | `happy`      |
| 2   | The same row copied twice into one page                                            | 201 twice, two independent rows                                                   | `happy`      |
| 3   | Read the destination back                                                          | the new row, its columns and its blocks, with fresh ids                           | `round-trip` |
| 4   | The source page read after the copy                                                | unchanged, including its row order                                                | `round-trip` |
| 5   | `version: "not-a-date"`                                                            | 400 `REQUEST_VALIDATION` naming `version` — the schema, not the service           | `validation` |
| 6   | `position: 51`                                                                     | 400 `REQUEST_VALIDATION` naming `position`                                        | `validation` |
| 7   | A body with no `sourceRowId`                                                       | 400 `REQUEST_VALIDATION` naming it required                                       | `validation` |
| 8   | A `sourceRowId` no row has                                                         | 404 `NOT_FOUND`                                                                   | `notfound`   |
| 9   | An unknown destination entry id                                                    | 404                                                                               | `notfound`   |
| 10  | A destination whose type never turned layout on                                    | 400 naming the switch                                                             | `validation` |
| 11  | A stale but parseable destination version                                          | 409 `CONFLICT`                                                                    | `conflict`   |
| 12  | No cookie, then a garbage token                                                    | 401 both times                                                                    | `unauth`     |
| 13  | An admin without `content:manage`                                                  | 403 `FORBIDDEN`                                                                   | `forbidden`  |
| 14  | An editor acting in A copies into B's entry                                        | 404 "Entry not found." — **this one is correct**                                  | `ownership`  |
| 15  | 🔒 a row whose block is members-only and scheduled, copied to another page (F-052) | the copy carries the same `requiresEntitlement`, `visibleFrom` and `visibleUntil` | `round-trip` |

**Not applicable.** `list`, `locale`, `pii`, `ratelimit`, `feature-gate`.
