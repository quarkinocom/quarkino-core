---
id: PATCH /admin/content-types/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/content-types.test.ts
dependsOn:
  - POST /admin/content-types/
settings: []
i18n: error messages only
notes: "Refuses `key` and `kind` structurally — they are absent from the schema, which is the whole of AC4's answer. `searchable` here changes what GET /search/ returns."
---

# PATCH /admin/content-types/{id} — scenarios

- **Auth:** admin · **Permission:** `content_types.edit`
- **Depends on:** `POST /admin/content-types/`
- **Test:** `test/endpoint/admin/content-types.test.ts`

## What this endpoint refuses by not offering

T30.30 AC4 asks that deleting or renaming a type key public routes resolve by is refused or cascaded.
The answer is structural: `updateContentTypeBodySchema` has no `key` and no `kind` property and
declares `additionalProperties: false`, and there is no `DELETE /admin/content-types/{id}` at all.
Sending either returns `400 REQUEST_VALIDATION` with `details.fields` naming it as an unknown field.

That is a better answer than a runtime refusal, and it is also a more fragile one to review: a
guarantee that consists of a property being _absent_ from a schema is removed by adding a line, with
nothing to fail. S5 asserts it, and asserts the row still holds its original key and kind afterwards
rather than trusting the 400.

Retirement is `isActive: false`, which is why `GET /` returns inactive types rather than hiding them.

## `searchable` is not a display flag

Flipping it changes what the **public** `GET /search/` returns. Measured: with `searchable: true` a
published entry of the type is found (`total: 1`); after `PATCH { searchable: false }` the same query
returns `total: 0`. That is a live cross-endpoint effect and S3 asserts it end to end rather than
asserting the column — a column assertion would pass against a search that ignores the flag entirely,
which is exactly the failure worth catching.

## Config is where the referential checks live

`normalizeContentTypeConfig` checks the shape, then `assertRelationConfigRefs` checks that every
reference names something real: `inheritsFrom.fieldKey` and `breadcrumbParentField` must be REFERENCE
fields **of this type**, each `reverseRelations[]` entry a real type and a REFERENCE field on it,
`specFormKey` an active form, `case.formSlug` a published one. None of this runs on `POST`, because a
type has no fields at create time.

These rejections are `422 VALIDATION_FAILED` with `details.fields` naming the path inside the config
that failed, every offender at once (#1099, F-601) — the same shape as the four field-config surfaces
after #833. The check happens past AJV, because the route's config schema is
`additionalProperties: true`. S4 asserts what is returned.

An unset config is **`null` in the column and `{}` in the response** — `toContentTypeDTO`
normalises it. So a test asserting "the rejected write changed nothing" has to read the column: the
API's view of an untouched config and of a config written as an empty object are the same value, and
only one of those means the write was refused. S4 asserts both.

`config.pathPattern` is where the type's entries live on the storefront (`/collections/{slug}`,
`/{key}/{slug}`). It must end with `/{slug}`, because a path is resolved back to its entry by its last
segment, and it is refused beside `hierarchy.composedUrls`, the other producer of an address: one
entry, one URL. The canonical, the sitemap and the path lookup read it through the entry's composed
address (`withComposedPaths`), so changing it moves every entry of the type at once. **Changing a
pattern, or switching `hierarchy.composedUrls` on, leaves one redirect rule for the whole pattern** (#304), unless
`redirectOldAddresses` is `false` (switching it off leaves none):
every old address answers 301 to its page's present one (`test/integration/address-redirects.test.ts`). S4d asserts the
refusals, `test/integration/type-path-pattern.test.ts` what the storefront then says.

The write also busts two caches — the sale-rule chain (`bustSaleRulesCache`) and page composition
(`bustPageDependency`) — because a type's config decides which sections a composed page has. Not
asserted here: the cache surfaces belong to M29 and M46, and a scenario here would be testing their
endpoints through this one.

## Lenses

- **operator** — claimed there is no way to correct a mistyped key. Correct and deliberate; the type
  is retired with `isActive: false` and a new one created. Recorded, not filed.
- **super-admin** — claimed `searchable` is an instance-wide switch over public content. It is, which
  is why S3 asserts through the public endpoint.
- **ui** — claimed the panel needs the full type back to re-render. Served.
- **customer / ux** — dismissed. No user object; single call.

| #   | Given / When                                                                                                              | Then                                                                                                                     | Class                   |
| --- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ----------------------- |
| S1  | `{ name: "…", description: "…" }`                                                                                         | 200; both persisted, `key` and `kind` untouched                                                                          | happy + round-trip      |
| S2  | `{ isRoutable: true, isActive: false }` — a different payload                                                             | 200; both flags persisted, and the type still appears in `GET /`                                                         | happy + round-trip      |
| S3  | 🔴 `{ searchable: false }` on a type with a published entry                                                               | 200; the same `GET /search/?q=…` goes from one result to none                                                            | round-trip              |
| S4  | 🔴 `config.inheritsFrom.fieldKey` naming a field that is not a REFERENCE of this type                                     | 422 `VALIDATION_FAILED` naming `config.inheritsFrom.fieldKey`; config unchanged                                          | validation              |
| S4c | `config.card.fields` naming an unknown field and an image; then one field twice; then two fields a card can carry         | 422 naming `config.card.fields[1]` and `[2]`, then `[1]`, config unchanged; then 200 and the list persisted in its order | validation + round-trip |
| S4d | `config.pathPattern` with `{slug}` not last; with `{locale}`; beside `hierarchy.composedUrls`; then `/collections/{slug}` | 422 on `config.pathPattern` three times, config unchanged; then 200, the pattern persisted and read back                 | validation + round-trip |
| S5  | 🔴 `{ key: "renamed" }`; then `{ kind: "SINGLETON" }`                                                                     | 400 `REQUEST_VALIDATION` naming each; the row keeps its original key and kind                                            | validation              |
| S6  | an unknown property; then `{ name: "" }`                                                                                  | 400 naming the property, then `name`                                                                                     | validation              |
| S7  | an id that does not exist; then one that is not a cuid                                                                    | 404 `NOT_FOUND` both times                                                                                               | notfound                |
| S8  | no cookie; then a garbage token                                                                                           | 401 both times, and the row is byte-identical afterwards                                                                 | unauth                  |
| S9  | an admin holding `media:manage` instead of `content:manage`                                                               | 403, and the row is byte-identical                                                                                       | forbidden               |

**Not applicable:** `conflict` (`key` is the only unique column and it cannot be written here),
`list`, `ownership` (no owner column), `feature-gate` (unflagged), `locale` (the record echoes the
authored `name`; translation is written through the translation endpoints), `pii` (no user object),
`ratelimit` (admin default only).

## Sale rules have their own endpoint (F-042)

`config.sale` used to be written here with a shape check only: any key, any value, no capability and no
audit row. The sale rules are written by `PUT /admin/content-types/{key}/sale-rules` alone, which checks
each rule against the panel registry, the caller's capabilities and its range. Here a `sale` that differs
from the stored one is **422** `content.sale_rules_have_their_own_endpoint` on `config.sale`, and the row
is unchanged. Sent back exactly as read, it is accepted, so a panel can save the whole config. A config
without `sale`, or `config: null`, keeps the stored sale rules instead of erasing them.

## Two people with it open (#95)

The read answers a `version`; a change may send it back. When somebody saved since, the change is
refused with 409 `common.changed_since_read` and their save stands; the form reloads. Without
`version` the last save wins, as before. Two saves of one version at the same moment are one save
and one 409: the write is a claim on the id and the version, so the row lock lets one through.
Test: `test/integration/stale-saves.test.ts`.

The sale rules are part of the type, so a sale-rules save moves the version too.
