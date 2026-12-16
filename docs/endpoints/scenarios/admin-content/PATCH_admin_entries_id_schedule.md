---
id: PATCH /admin/entries/{id}/schedule
auth: admin
feature: "—"
test: test/endpoint/admin/entries.test.ts
dependsOn:
  - POST /admin/entries/
  - POST /admin/entries/{id}/publish
settings: []
i18n: error messages only
notes: "Sets a time; the sweep does the work. A manual publish does NOT clear a pending unpublish — the two coexist, deliberately."
---

# PATCH /admin/entries/{id}/schedule — scenarios

- **Auth:** admin · **Permission:** `content.*.publish`
- **Depends on:** `POST /admin/entries/`, `POST /admin/entries/{id}/publish`
- **Test:** `test/endpoint/admin/entries.test.ts`

## This endpoint does not publish anything

It writes `scheduledPublishAt` / `scheduledUnpublishAt` and returns. The transition is performed later
by `runDueContentSchedules(now)`, driven by the `contentScheduleQueue` worker (M16 T16.3). So there
are three states to separate and a test that conflates any two proves less than it looks:

1. **Scheduled, not yet due** — the row carries a future time and is still `DRAFT`. Public: 404.
2. **Swept before the time** — the sweep runs and reports `published: 0`. Public: still 404.
3. **Swept after the time** — `published: 1`. Public: 200.

State 2 is the one worth having. A test that only schedules and then sweeps at a due time cannot tell
a working scheduler from one that publishes everything it finds, and that is precisely the failure
that would put an embargoed page live early. Measured on this branch, in that order: 404, then
`{"published":0,...}` and 404, then `{"published":1,...}` and 200.

The scheduler service is already covered end to end by `test/integration/content-schedule.test.ts`
(T16.3) — the sweep's idempotence, the future entry left alone, the due unpublish, the ops alert. The
scenarios here do not restate those. What they add is the **public visibility in between**, which is
T30.31 AC2's actual wording and the half an integration test of the sweep does not reach.

## A past time is refused, and that is the only thing this endpoint validates

`{ publishAt: <yesterday> }` returns `400 BAD_REQUEST` — "publishAt must be in the future." Note the
shape: a service-raised `BadRequestError`, so no `details.fields` (the #833 family). Asserted as it
stands.

## A manual publish leaves a pending unpublish standing

Set `unpublishAt` on a draft, then publish it by hand. The scheduled unpublish is **not** cleared:
the row keeps `scheduledUnpublishAt`, and a later sweep reports `unpublished: 1` and the public URL
goes to 404.

That is defensible — "take it down at midnight" is an instruction about the content, not about the
route it took to get live — and it is also the kind of thing an operator does not expect, because
they published by hand and may reasonably think they took manual control. It is not filed: nothing is
lost, the row plainly carries the field, and the behaviour is consistent. It is asserted (S6) so that
whichever way it is decided later, the decision is a visible one.

## Lenses

- **operator** — claimed there is no way to see what is scheduled without opening each entry. True:
  the list has no scheduled filter. Recorded, not filed; the field is on the record.
- **customer** — claimed an embargoed page must not leak early. That is state 2 above, and S3 is it.
- **ux** — claimed publishing by hand should cancel the schedule. Survives as S6's prose; it is a
  product decision, not a defect.
- **ui / super-admin** — dismissed.

| #   | Given / When                                                        | Then                                                                   | Class              |
| --- | ------------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------ |
| S1  | `{ publishAt: <+1h> }` on a DRAFT                                   | 200; `scheduledPublishAt` persisted, `status` still `DRAFT`            | happy + round-trip |
| S2  | `{ unpublishAt: <+1h> }` on a PUBLISHED entry — a different payload | 200; `scheduledUnpublishAt` persisted, still `PUBLISHED`               | happy + round-trip |
| S3  | 🔴 the S1 entry, swept at a time **before** the schedule            | the sweep reports `published: 0`, and the public URL still 404s        | round-trip         |
| S4  | 🔴 the same entry, swept at a time **after** the schedule           | `published: 1`, and the public URL serves 200                          | round-trip         |
| S5  | `{ publishAt: <yesterday> }`                                        | 400 `BAD_REQUEST`, no `details.fields`; the row is unchanged           | validation         |
| S6  | 🔴 `unpublishAt` set, then a manual publish, then a later sweep     | the schedule survives the manual publish: `unpublished: 1`, public 404 | round-trip         |
| S7  | a malformed date; then an unknown property                          | 400 `REQUEST_VALIDATION` with `details.fields` naming each             | validation         |
| S8  | an id that does not exist; then a soft-deleted entry                | 404 `NOT_FOUND` both times                                             | notfound           |
| S9  | no cookie; then a garbage token                                     | 401 both times, and no schedule is written                             | unauth             |
| S10 | an admin holding `media:manage` instead of `content:manage`         | 403, and no schedule is written                                        | forbidden          |

**Not applicable:** `list`, `ownership` (org-scoped, covered by `entry-scope.test.ts`),
`feature-gate` (unflagged), `conflict` (no unique key written), `locale`, `pii`, `ratelimit`
(admin default only).
