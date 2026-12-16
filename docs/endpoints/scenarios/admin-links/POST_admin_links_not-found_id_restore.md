---
id: POST /admin/links/not-found/{id}/restore
auth: admin
feature: "—"
test: test/endpoint/admin/not-found-collector.test.ts
dependsOn:
  - POST /admin/links/not-found/{id}/dismiss
settings: []
i18n: n/a
notes: "Idempotent by shape — restoring a path that was never dismissed is a 200 no-op, which is deliberate and is the opposite of DELETE on this surface."
---

# POST /admin/links/not-found/{id}/restore — scenarios

- **Auth:** admin · **Permission:** `links.edit` (expanded from `content:manage`)
- **Test:** `test/endpoint/admin/not-found-collector.test.ts`

## Undo, and it clears the watermark as well as the flag

`restoreNotFoundPath` nulls both `dismissedAt` and `dismissedAtHitCount`. Clearing the second is what
makes it a real undo rather than a re-show: a path restored with its old watermark intact would be
judged against a number it was dismissed at, and the resurfacing arithmetic
(`hitCount - dismissedAtHitCount`) would compare a live count against a stale baseline. S2 asserts both
columns for that reason, and not only the one that decides the listing.

## 🔴 Restoring something that was never dismissed is a 200

It writes null over null and audits the act. That is deliberate and worth saying, because the sibling
verb on this surface behaves the opposite way: `DELETE /admin/links/redirects/{id}` answers 404 the
second time. The difference is what the request MEANS. "Put this back in the queue" is a statement about
the state the operator wants, and it is satisfied; "delete this row" is a statement about a row, and the
second one has no row to act on.

An operator clicking restore twice is not making a mistake, and telling them they are would be the
error. S4 asserts it so that a future change to 409 is a decision somebody makes rather than one that
arrives.

## Not applicable

`list`, `conflict` (see above — a repeat is a 200 by decision), `validation` (the only input is the path
parameter), `feature-gate`, `locale`, `pii`, `ratelimit` (tier `authenticated-write`, derived and
centrally asserted).

| #   | Given / When                                                       | Then                                                                           | Class              |
| --- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------ | ------------------ |
| S1  | a dismissed path                                                   | 200 with `dismissedAt` null, and the row back in the default queue listing     | happy · round-trip |
| S2  | the same, reading the row                                          | BOTH `dismissedAt` and `dismissedAtHitCount` are null — the watermark goes too | round-trip         |
| S3  | dismiss, restore, dismiss again                                    | the second dismissal writes a fresh watermark from the current hit count       | edge               |
| S4  | a path that was never dismissed                                    | 200 and nothing changes — restore is idempotent by shape, unlike DELETE        | happy · edge       |
| S5  | an id that never existed                                           | 404 `NOT_FOUND` in the standard envelope                                       | notfound           |
| S6  | a restore, then the audit log                                      | one `not_found.restore` row naming the actor and the path                      | round-trip         |
| S7  | an admin lacking `content:manage`, then a customer, then no cookie | 403 `FORBIDDEN`, 403, then 401 `UNAUTHORIZED`                                  | forbidden · unauth |

## 🔴 S3 is the pair that catches a half-restore

A restore that cleared only `dismissedAt` looks correct everywhere except here: the row comes back, the
listing is right, S1 and S4 pass. The failure appears one action later, when the path is dismissed again
and the watermark is compared against a baseline that was never cleared. S3 walks the cycle rather than
the step, which is the only way that shows.
