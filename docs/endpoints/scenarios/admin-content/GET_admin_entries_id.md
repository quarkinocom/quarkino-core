---
id: GET /admin/entries/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/entries.test.ts
dependsOn:
  - POST /admin/entries/
settings: []
i18n: error messages only
notes: "404s for a soft-deleted entry — the opposite of GET /admin/content-fields/{id}, which keeps returning a deactivated field."
---

# GET /admin/entries/{id} — scenarios

**Labels (F-230).** The answer carries `labels` (`key`, `name`, `colour`, `assignedAt`) beside the record: the labels on it that this operator may use, as the label list shows them; none is `[]`.

- **Auth:** admin · **Permission:** `content.*.view`
- **Depends on:** `POST /admin/entries/`
- **Test:** `test/endpoint/admin/entries.test.ts`

## A 404 that means two different things, deliberately

`findEntryById` narrows on the id, on `deletedAt: null` unless told otherwise, **and** on the viewer's
access (`whereFor(viewer)`). A row outside the caller's organisation, or restricted by
`visibleToRoleIds`, comes back as `null` and the service turns that into a **404, not a 403** — so a
caller cannot learn that an entry exists by being refused it (T33.3b).

That is the right choice and it makes this endpoint's `notfound` class carry more weight than usual:
"missing", "deleted" and "not yours" are one answer on purpose. The organisation axis has its own
coverage in `entry-scope.test.ts` and the leakage matrix and is not restated here; what this document
pins is that a **soft-deleted** entry is one of the three.

## The retirement rules of this area do not agree, and both are right

- `GET /admin/content-fields/{id}` returns a **deactivated** field with `isActive: false`, because the
  entry editor has to render a value stored under a field the picker no longer offers.
- `GET /admin/entries/{id}` **404s** a soft-deleted entry, because a deleted entry is not being
  rendered anywhere.

Two neighbouring endpoints in one area with opposite answers to "does retirement hide it". Written
down because a reader who learns one will assume the other, and the assumption is wrong in both
directions. It is also the fact that makes **#858** bite: the row is unreachable here, and its slug is
still taken.

## Lenses

- **ui** — claimed the editor builds from this response: data, seo, status, schedule, visibility.
  Served; S1 asserts the shape rather than only the id.
- **customer** — claimed no credential material should ride along with the author. Asserted as S5 over
  the whole body at any depth.
- **operator** — claimed a 404 should distinguish "deleted" from "never existed". It should not, for
  the reason above. Dismissed, with the reasoning recorded.
- **super-admin / ux** — dismissed.

| #   | Given / When                                           | Then                                                                                              | Class     |
| --- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------- | --------- |
| S1  | an existing DRAFT entry                                | 200 with `status`, `slug`, `urlEncode`, `locale` and `data` matching                              | happy     |
| S2  | a PUBLISHED entry carrying field values                | 200; `data` comes back as stored — a different subject                                            | happy     |
| S8  | a piece pinned with an end, then unpinned              | `pinnedAt`, `pinnedOrder`, `pinnedUntil` on every language of it, here and in the list; then null | happy     |
| S3  | 🔴 a soft-deleted entry                                | 404 — unlike `GET /admin/content-fields/{id}`, which keeps answering                              | notfound  |
| S4  | an id that does not exist; then one that is not a cuid | 404 `NOT_FOUND` both times, never a 500                                                           | notfound  |
| S5  | any successful read                                    | no `passwordHash` or token material anywhere in the body, at any depth                            | pii       |
| S6  | no cookie; then a garbage token                        | 401 both times                                                                                    | unauth    |
| S7  | an admin holding `media:manage`; then a customer       | 403 both times                                                                                    | forbidden |
| S9  | the same child                                         | `parentId` and `path` as in the list                                                              | happy     |

**Not applicable:** `round-trip` (read-only), `validation` (the only input is a path id, covered by
S4), `conflict`, `list` (single resource), `ownership` (org-scoped, covered by `entry-scope.test.ts`),
`feature-gate` (unflagged), `locale` (the entry carries its own), `ratelimit` (admin default only).
