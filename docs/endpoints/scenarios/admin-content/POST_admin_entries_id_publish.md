---
id: POST /admin/entries/{id}/publish
auth: admin
feature: "—"
test: test/endpoint/admin/entries.test.ts
dependsOn:
  - POST /admin/entries/
  - GET /content/{typeKey}/{slug}
settings: []
i18n: error messages only
notes: "The only endpoint in this bundle whose effect is on a PUBLIC surface, so it is asserted there — an admin 200 proves nothing about what a visitor sees."
perf:
  notBenchable: "idempotent state transition — every request after the first measures the no-op"
---

# POST /admin/entries/{id}/publish — scenarios

- **Auth:** admin · **Permission:** `content.*.publish`
- **Depends on:** `POST /admin/entries/`, `GET /content/{typeKey}/{slug}`
- **Test:** `test/endpoint/admin/entries.test.ts`

## The assertion has to be made on the other side of the wall

Publication state is what the entire public surface keys off, and this endpoint is the switch. A test
that checks `status === "PUBLISHED"` in the response proves that a column moved. It does not prove
that a visitor can now read the page, and those are different claims: the public read applies
`deletedAt: null`, `status: "PUBLISHED"` **and** `PUBLIC_VISIBILITY` (the per-entry `visibleToRoleIds`
restriction from M33 T33.3b), so an entry can be `PUBLISHED` and still invisible.

So the scenarios below assert through `GET /content/{typeKey}/{slug}` — 404 before, 200 after — and
the reverse for unpublish. That is T30.31 AC1 as written, and it is written that way for this reason.

## Required values are enforced at create, not deferred to publish

Worth knowing before writing a test against this: an entry cannot reach a publishable state carrying
an empty required field, because `POST /admin/entries/` already refuses it —
`422 VALIDATION_FAILED` with `details.fields` naming the field. So "publish an incomplete draft" is
not a reachable state through the API, and there is no second validation gate here.

That is a design worth stating rather than a gap: the alternative — permissive drafts, validated at
publish — is common, and this product chose the other one. A reader looking for a publish-time
validation scenario should know it would be testing a state the API cannot produce.

## Idempotent in `status`, and not in `publishedAt`

Publishing twice returns 200 both times and the entry stays published. But `publishEntry` writes
`publishedAt: new Date()` unconditionally, with no already-published branch, so **the second call
moves the publication date to now** — and `publishedAt` is on the public response body.

"Publish" is the button an editor presses after fixing a typo on a live page; in most editorial tools
it means _save and publish_, so a second press is routine. A two-year-old article corrected today then
reads as published today, and moves to the top of any date-ordered feed. Filed as **#861**; S3 asserts
the `status` half live and S3b is `it.skip` with the link.

Note what already works in favour of the smaller fix: unpublishing sets `publishedAt: null`, so
stamping only when the column is null would still re-date an entry that was taken down and put back —
which is the behaviour somebody would actually want.

## A unique anchor is not the same as the right anchor

Proving S1 could fail took two attempts, and the first one is worth writing down.

The obvious sabotage is to drop `status: "PUBLISHED"` from the public read's WHERE clause. There is
such a clause in `entry.repository.ts`, the string is **unique in the file**, the standard
`s.count(old) == 1` assertion passed, the patch applied — and the whole suite stayed **green**.

The clause belongs to `findPublishedEntryBySlug`. The route calls `findEntryBySlug(type.id, slug,
locale, { publishedOnly: true })`, which is a different function with its own predicate. Sabotaging
that one turns **seven** scenarios red across publish, unpublish and schedule.

The uniqueness check protects against patching two places at once. It does nothing about patching one
wrong place, and the symptom is identical to "the test does not catch this" — which is how a correct
test gets rewritten. The only thing that distinguishes them is following the call chain from the route
to the query before believing a green sabotage.

## Lenses

- **customer** — claimed a visitor should never see a draft. Asserted directly: S1's first half is the
  404 before publishing, which is the claim.
- **operator** — claimed publish should say what will become visible. It returns the entry; the page
  it produces is a separate read. Dismissed.
- **super-admin** — claimed `content.*.publish` is a separable power from `content.*.edit`. The
  permissions are declared separately on the routes, and both expand from the single `content:manage`
  capability, so no role can hold one without the other today. Recorded; the `forbidden` row asks for
  the refusal that exists.
- **ui / ux** — dismissed; single call, whole entry returned.

| #   | Given / When                                                | Then                                                                                                  | Class              |
| --- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | 🔴 a DRAFT entry of a routable type                         | 404 on the public URL before; 200 with `status: PUBLISHED` after; **200 on the public URL**           | happy + round-trip |
| S2  | a second entry of the same type — a different subject       | 200; the first entry's state is untouched                                                             | happy + round-trip |
| S3  | publish the same entry twice                                | 200 both times; still `PUBLISHED` and still readable publicly                                         | conflict           |
| S3b | 🔴 the same, looking at `publishedAt`                       | unchanged — **skipped, #861**: today the second call re-stamps it to now                              | conflict           |
| S3c | 🔴 an entry whose REFERENCE field points at a DRAFT         | 422 `VALIDATION_FAILED` naming the field — a live page cannot link to something a visitor cannot open | validation         |
| S4  | an id that does not exist; then one that is not a cuid      | 404 `NOT_FOUND` both times, never a 500                                                               | notfound           |
| S5  | 🔴 a soft-deleted entry                                     | 404 — a deleted row cannot be published back into public view                                         | notfound           |
| S6  | no cookie; then a garbage token                             | 401 both times, and the entry is still a DRAFT afterwards                                             | unauth             |
| S7  | an admin holding `media:manage` instead of `content:manage` | 403, and the entry is still a DRAFT                                                                   | forbidden          |

**Not applicable:** `list`, `ownership` (entries are org-scoped, not
user-owned; the organisation axis is covered by `entry-scope.test.ts`), `feature-gate` (unflagged),
`locale` (the response echoes the entry's own locale), `pii` (no user object beyond an author id),
`ratelimit` (admin default only).
