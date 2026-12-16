---
id: GET /admin/layout-templates/
auth: admin
feature: "—"
test: test/endpoint/admin/layout-templates.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "Its own permission resource (AC5) — `layout_templates.view`, not a verb on content types. The list is instance-wide by classification, which is also how #976 reaches a third tenant."
---

# GET /admin/layout-templates/ — scenarios

- **Auth:** admin · **Permission:** `layout_templates.view` · **Feature:** none
- **Test:** `test/endpoint/admin/layout-templates.test.ts`

## AC5 holds, and the reason it is its own resource is worth keeping

The four route guards are `layout_templates.view`, `.create`, `.edit` and `.destroy` — a separate
catalogue resource, not `content_types.*`. The criterion's own phrasing is the argument: composing a
page is an editorial right, and deciding which layouts the instance offers is configuration. The two
happen to arrive together today, because `content:manage` expands to
`["content.*", "content_types", "layout_templates", "links", "collections"]`, but they are separable
in the catalogue, which is the thing that has to be true for the distinction to mean anything later.

**So the `forbidden` scenario asserts the one boundary that exists**: an admin without
`content:manage` is refused. A four-way verb sweep would be four tests of one grant. This is the
opposite failure to #691 — reached by exactly one capability rather than by none — and worth writing
down as a decision rather than leaving the single assertion looking thin.

## Instance-wide, by classification, and that is where #976 lands

`scoped-tables.ts` classifies `LayoutTemplate` as `global_`, so this list narrows by nothing: every
admin in the instance sees every template. The registry's stated reason is that a template is a
shape and _"holds no organisation's data"_. That is true of a hand-written template and of a
structure-only capture, and false of a capture taken with `includeData: true` — which is #976. The
list is where the consequence becomes visible: a third organisation's editor opening this page sees
the captured template, name and all.

Nothing about the list itself is wrong. It is recorded here because a reader looking for the leak
will come to the read that exposes it before the write that created it.

## Soft-deleted templates do not appear

`deletedAt` is a soft delete and the list filters it out, which is what makes the delete safe to
offer: a preset the owner threw away stays out of the picker and stays out of the re-seed's way.

## Scenarios

| #   | Given / When                               | Then                                                           | Class        |
| --- | ------------------------------------------ | -------------------------------------------------------------- | ------------ |
| 1   | Two templates exist                        | 200; both, with their rows, columns and blocks                 | `happy`      |
| 2   | `?contentTypeId=` naming one of them       | 200; only the templates that apply to that type                | `happy`      |
| 3   | `?page=0` and `?pageSize` over the maximum | 400 `REQUEST_VALIDATION` naming the field                      | `validation` |
| 4   | `?nope=1`                                  | 400 `REQUEST_VALIDATION`, "Unknown field."                     | `validation` |
| 5   | No templates at all                        | 200 with an empty collection, not a 404                        | `list`       |
| 6   | A template that has been deleted           | absent from the list, while its row still exists               | `list`       |
| 7   | No cookie, then a garbage token            | 401 both times                                                 | `unauth`     |
| 8   | An admin without `content:manage`          | 403 `FORBIDDEN`                                                | `forbidden`  |
| 9   | Any listing                                | no `passwordHash`, `twoFactorSecret`, `recoveryCodes` or token | `pii`        |

**Not applicable.** `notfound` — no id. `round-trip`, `conflict` — a read. `locale` — a template's
name is the operator's own text and is not translated. `ratelimit` — no per-route limiter.
`feature-gate` — layout is a content-type config switch and templates are not behind it; a template
can be authored before any type turns layout on.
