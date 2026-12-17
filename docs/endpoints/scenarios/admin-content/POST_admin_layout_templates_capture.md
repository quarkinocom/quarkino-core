---
id: POST /admin/layout-templates/capture
auth: admin
feature: "—"
test: test/endpoint/admin/layout-templates.test.ts
dependsOn:
  - GET /admin/entries/{id}/rows
settings: []
i18n: n/a
notes: "AC4 and AC6. #976 RESOLVED — `includeData` is gone: it copied one tenant's words into an instance-wide artefact, which falsified the reason LayoutTemplate is exempt from organisation scoping. A capture is a shape by construction now. #966 scoped the source entry."
---

# POST /admin/layout-templates/capture — scenarios

- **Auth:** admin · **Permission:** `layout_templates.create` · **Feature:** none
- **Depends on:** `GET /admin/entries/{id}/rows`
- **Test:** `test/endpoint/admin/layout-templates.test.ts`

## AC4 holds, and it is now a property of the code rather than of a default

```ts
blocks: column.blocks.map((block) => ({
  blockTypeId: block.blockTypeId,
})),
```

A capture carries the structure and none of the page's text. There is no flag to set: the criterion
— _a template is a shape, and copying a real page's words into a reusable artefact is rarely what
the editor meant_ — is true by construction.

## 🔴 What it used to do, and why the flag went rather than the classification

`LayoutTemplate` is classified `global_` in `scoped-tables.ts`, on this stated reason:

> a reusable page SHAPE, like a content type or a field definition rather than like content. …
> **the template holds no organisation's data** — the pages built FROM it are scoped, because
> entries are.

`includeData: true` made that sentence false. Measured with three organisations and a block on
**beta's** page reading `BETA-CONFIDENTIAL-PRICING`:

```
alpha:  POST /admin/layout-templates/capture {"entryId":"<beta's>", …, "includeData":true}  → 201
gamma:  GET  /admin/layout-templates/<id>                                                   → 200
        …"data":{"headline…":"BETA-CONFIDENTIAL-PRICING"}…
```

Gamma is a third organisation with no relationship to either. **Two independent halves.** The second
— that the source entry need not be yours, because `captureTemplateFromEntry` resolved it through an
unscoped `requireLayoutEnabledEntry` — is #966, and it is fixed. The first needed no other defect at
all: a tenant capturing their **own** page with the flag set was publishing their copy to every other
tenant, and nothing in the request, the response or the panel said so.

Three answers were open: scope a captured-with-data template, drop the flag, or state the consequence
beside the toggle. **The flag was dropped.** It is the repair that adds neither a migration nor a
`LayoutTemplate` that is `global_` on some rows and not on others, and AC 2 of this bundle — which
asked for the flag — contradicts AC 4 of the same bundle, which says a template is a shape. Only one
of those can be true of an instance-wide artefact. The withdrawal is recorded in
`test/integration/layout-templates.test.ts` where AC 2's case was, and in `docs/api-versioning.md`.

**`test/integration/scoped-tables.test.ts` passed throughout**, and its limit is the point: it checks
that every model is classified and that the classification carries a justification in prose. It
cannot check whether the prose is **true**. That is a third variety of registry failure beside
#972's — not an exemption keyed at the wrong granularity, but a justification that was true when
written and was falsified by a flag on a route in another file.

## AC6 — the round trip, and the source untouched

Capture a page, apply the result to a fresh entry, and the structure matches the source exactly with
the source unmodified. `test/integration/layout-templates.test.ts` owns it (capture AC3/AC4); this
file asserts the wire contract and the refusals.

Capture takes **top-level rows only** (`rows.filter((row) => row.depth === 0)`), so a page whose
content sits inside container blocks captures as a shell. Worth knowing rather than filing: a
template is a top-level shape by construction, and nesting is a property of the blocks an editor
later places.

## Scenarios

| #   | Given / When                                                                                       | Then                                                                                                                                                        | Class        |
| --- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| 1   | A two-row page captured                                                                            | 201; the shapes and columns match, and no block data is present                                                                                             | `happy`      |
| 2   | The same request carrying `includeData: true`                                                      | 400 `REQUEST_VALIDATION` naming it — the flag is gone (#976)                                                                                                | `validation` |
| 3   | Apply the capture to a fresh entry                                                                 | the composition matches the source, and the source is unchanged                                                                                             | `round-trip` |
| 4   | A capture read by an admin of another organisation                                                 | 200, and it carries none of the source tenant's words                                                                                                       | `pii`        |
| 5   | An editor of one organisation captures another's page                                              | 404 `NOT_FOUND` (#966)                                                                                                                                      | `ownership`  |
| 6   | A body with no `entryId`, and one with no `key`                                                    | 400 `REQUEST_VALIDATION` naming each                                                                                                                        | `validation` |
| 7   | An `entryId` no entry has                                                                          | 404 `NOT_FOUND`                                                                                                                                             | `notfound`   |
| 8   | An entry whose type never turned layout on                                                         | 400 naming the switch                                                                                                                                       | `validation` |
| 9   | A `key` another template already holds                                                             | refused, the same way the plain create is                                                                                                                   | `conflict`   |
| 10  | No cookie, then a garbage token                                                                    | 401 both times                                                                                                                                              | `unauth`     |
| 11  | An admin without `content:manage`                                                                  | 403 `FORBIDDEN`                                                                                                                                             | `forbidden`  |
| 12  | A page with no rows at all                                                                         | 201 with an empty template — a shape with nothing in it is still a shape                                                                                    | `happy`      |
| 13  | An operator of another organisation (a tenant) who holds the permission, writing a layout template | 403 `FORBIDDEN`, key `layout.templates_are_the_instances`; every row is unchanged. Acting in the root, or holding the permission with `:all_orgs`, succeeds | `forbidden`  |

**Not applicable.** `list`, `locale`, `ratelimit`, `feature-gate`.
