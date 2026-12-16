---
id: GET /admin/entries/{id}/rows
auth: admin
feature: "—"
test: test/endpoint/admin/entry-layout.test.ts
dependsOn:
  - GET /admin/entries/{id}
settings: []
i18n: n/a
notes: "The read that hands out the version every rearrangement has to present back — so it is half of the concurrency control, not just a listing. 🔴 #966: it serves another organisation's composition."
---

# GET /admin/entries/{id}/rows — scenarios

- **Auth:** admin · **Permission:** `content_types.view` · **Feature:** none
- **Depends on:** `GET /admin/entries/{id}`
- **Test:** `test/endpoint/admin/entry-layout.test.ts`

## This read is half of the write path

`{ rows, version }`, where `version` is the entry's `updatedAt` as an ISO string. Every
rearrangement takes that value back as `expectedVersion` and `claimVersion` matches it in a
conditional `UPDATE`, so an editor who did not read cannot write. That makes this endpoint part of
the concurrency control rather than a convenience listing, and it is why the scenarios assert the
version is present and usable rather than only that rows come back.

## Two refusals that are deliberately different

```
GET /admin/entries/{unknown id}/rows        → 404  "Entry not found."
GET /admin/entries/{a flat type's entry}/rows → 400  "This content type is not laid out in rows and
                                                     columns. Turn layout on for the type first."
```

The second is a 400 and the service says why: the entry exists and the caller may see it, so a 404
would send somebody looking for a missing row rather than for a switch they have not turned on.
Layout is opt-in per content type and defaults off (D46.1), and this is the criterion's first half
— the second half, that such a type's page payload is unchanged, belongs to the public read and is
owned by `test/integration/layout-payload.test.ts` AC4.

## Nothing here is open

Unlike the UGC moderation surface two bundles over, every response on this router is a **declared**
schema — `layoutRowsResponseSchema` names `rows`, `version`, and each row's `id`, `shape`,
`sortOrder`, `depth`, `parentBlockId` and `columns`. `fast-json-stringify` therefore strips anything
the mapper adds. A leak assertion over this body tests the schema; a mapper that started returning
the entry's `organizationId` would be silently dropped on the wire. Recorded because the two
surfaces sit in the same bundle round and the right sabotage differs between them.

## What is already covered elsewhere

`test/integration/layout-rows.test.ts` owns the deterministic ordering of rows and their columns
(its AC6) and the opt-in refusal (its AC7 reference). `layout-nesting.test.ts` owns reading the
whole tree in one query. This file does not restate them.

## Scenarios

| #   | Given / When                                                | Then                                                           | Class        |
| --- | ----------------------------------------------------------- | -------------------------------------------------------------- | ------------ |
| 1   | An entry with two rows of different shapes                  | 200; both rows with their derived columns and widths           | `happy`      |
| 2   | An entry whose type has layout on but which has no rows yet | 200 `{ rows: [], version }` — empty, not 404                   | `happy`      |
| 3   | Any successful read                                         | `version` is present and is the value a reorder accepts        | `happy`      |
| 4   | An id no entry has                                          | 404 `NOT_FOUND` in the standard envelope                       | `notfound`   |
| 5   | An entry whose content type never turned layout on          | 400 `BAD_REQUEST` naming the switch, not a 404                 | `validation` |
| 6   | No cookie, then a garbage token                             | 401 both times                                                 | `unauth`     |
| 7   | An admin without `content:manage`                           | 403 `FORBIDDEN`                                                | `forbidden`  |
| 8   | The serialised body of a populated composition              | no `passwordHash`, `twoFactorSecret`, `recoveryCodes` or token | `pii`        |
| 9   | 🔴 An editor acting in organisation A reads B's entry       | **should** 404; today 200 with B's composition — `skip`, #966  | `ownership`  |

**Not applicable.** `round-trip` — a read. `conflict` — nothing is written. `list` — the rows of one
entry are not a paginated collection and are capped at 50 by the write side. `locale` — the payload
carries no translated text; a row is structure. `ratelimit` — no `config.rateLimit` on this router.
`feature-gate` — layout is a content-type config switch, not a feature flag, and scenario 5 is that
switch.
