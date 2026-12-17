---
id: PATCH /admin/layout-templates/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/layout-templates.test.ts
dependsOn:
  - GET /admin/layout-templates/{id}
settings: []
i18n: n/a
notes: "AC1's editing half. It accepts name, description and contentTypeId — and NOT rows, so a template's structure is immutable after creation and the one-time-copy guarantee is a shape rather than a behaviour."
---

# PATCH /admin/layout-templates/{id} — scenarios

- **Auth:** admin · **Permission:** `layout_templates.edit` · **Feature:** none
- **Depends on:** `GET /admin/layout-templates/{id}`
- **Test:** `test/endpoint/admin/layout-templates.test.ts`

## What this endpoint deliberately cannot do

```ts
export const updateTemplateBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    name: { type: "string", minLength: 1, maxLength: 200 },
    description: { type: ["string", "null"], maxLength: 1000 },
    contentTypeId: { type: ["string", "null"], maxLength: 64 },
  },
} as const;
```

`rows` is not there, so `{"rows":[…]}` is a `400` naming it as an unknown field. **A template's
structure cannot be changed after it is created**, by any route.

That is the bundle's headline guarantee in its strongest form. AC1 asks that editing a template
leave pages built from it byte-identical, and the usual way to satisfy that is for the apply code to
copy rather than link. Here there is a second, structural reason: there is no structure edit to
propagate. A live-linked implementation would not merely be a different choice in
`applyTemplateToEntry`, it would need a route that does not exist.

The limitation that comes with it is real and belongs in the document rather than being discovered:
correcting a typo in a template's shape means creating a new template, and the old key stays held by
the soft-deleted row forever.

## Renaming and repointing are the two edits that exist

`name` and `description` are labels. `contentTypeId` decides which types the template offers itself
to, and repointing it at another type is the change most likely to look like it should affect
existing pages — it does not, which is exactly what
`test/integration/layout-templates.test.ts` AC2 proves by renaming, repointing **and** deleting a
template and asserting the applied page is unchanged. That file owns AC1; this one asserts the wire
contract and the round-trip.

## Scenarios

| #   | Given / When                                                                                       | Then                                                                                                                                                        | Class        |
| --- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| 1   | `{"name":"Renamed"}`                                                                               | 200; the new name in the response                                                                                                                           | `happy`      |
| 2   | `{"contentTypeId":null}` on a template pinned to a type                                            | 200; it now offers itself to any laid-out type                                                                                                              | `happy`      |
| 3   | Either edit, read back through `GET /{id}`                                                         | the persisted field, and the rows untouched                                                                                                                 | `round-trip` |
| 4   | 🔴 `{"rows":[{"shape":"12"}]}`                                                                     | 400 `REQUEST_VALIDATION`, `details.fields.rows` = "Unknown field."                                                                                          | `validation` |
| 5   | `{"name":""}`                                                                                      | 400 `REQUEST_VALIDATION` naming `name`                                                                                                                      | `validation` |
| 6   | A `contentTypeId` no type has                                                                      | 400 naming it                                                                                                                                               | `notfound`   |
| 7   | An id no template has, and a deleted template                                                      | 404 both times                                                                                                                                              | `notfound`   |
| 8   | No cookie, then a garbage token                                                                    | 401 both times                                                                                                                                              | `unauth`     |
| 9   | An admin without `content:manage`                                                                  | 403 `FORBIDDEN`                                                                                                                                             | `forbidden`  |
| 10  | An operator of another organisation (a tenant) who holds the permission, writing a layout template | 403 `FORBIDDEN`, key `layout.templates_are_the_instances`; every row is unchanged. Acting in the root, or holding the permission with `:all_orgs`, succeeds | `forbidden`  |

**Not applicable.** `conflict` — `key` is not editable, so there is no unique field to collide on.
`list`, `locale`, `pii`, `ratelimit`, `feature-gate`.
