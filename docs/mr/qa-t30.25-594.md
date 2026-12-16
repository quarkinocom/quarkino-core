# T30.25 — Member dashboard, feed, notifications & saved articles

Endpoint QA for the seven endpoints of issue #594 — the signed-in member's home.

`docs/endpoints/scenarios/cases/*` (seven) · `test/endpoint/dashboard/me-dashboard.test.ts` —
39 scenarios.

There was no endpoint-level coverage of this surface; the "Current state" said all seven were
reached only from elsewhere, and that was right.

## 🔴 There is no serialisation net on any of the seven

Every response in `me-dashboard.routes.ts` declares `{ type: "object", additionalProperties: true }`.
Fastify strips **nothing** on any of them, and one of them is the composite that aggregates the
caller's cases, notifications, saved articles and profile.

So the explicit maps in `me-dashboard.service.ts` are the only thing shaping these payloads, and
every scoping assertion in this bundle is written over the **whole serialised body** against values
only a second account has — rather than key by key, which a leak arriving under a new name would
pass.

## 🔴 AC 3 — six aggregates, any one of which could be the one that leaks

`getMeDashboard` runs six queries in parallel and five of them are scoped by `userId`
**separately**. That is what makes the criterion sharp: a mistake in exactly one produces a
dashboard that is correct in every visible way — right name, right case, right completion — with one
number or one row belonging to somebody else. A test that checked the shape, or even each
aggregate's value, could pass while `recentNotifications` carried a stranger's.

The scenario asserts five distinct values of the second account are absent from the raw body,
**and** that the four aggregates read zero. Both halves are load-bearing and neither covers the
other: an unscoped `countSavedArticles` leaks a **number** with no row content, so nothing of the
other account's appears anywhere in the body and only `savedCount: 0` turns red (sabotage 10).

## 🔴 AC 1 — idempotence is that the timestamp does not move

"Re-posting the same ids changes nothing further" is easy to satisfy accidentally and easy to test
badly. The mark is `updateMany({ where: { userId, readAt: null, id: { in: ids } } })`, so a row
already read is not matched and `readAt` records when somebody **first** read the notice rather than
when they last refreshed the page. The scenario captures the timestamp after the first call and
compares it after the second; asserting only a 200 would pass for an unconditional update.

The other half — a foreign id is _ignored_ rather than refused — is sent **beside the caller's own
id**, so the assertion is that one was marked and the other was not, in one 200.

## 🔴 AC 2 — saving twice, and the timestamp again

`saveArticle`'s upsert has an empty `update`, and that emptiness is the decision: a re-save that
touched `createdAt` would move the article to the top of somebody's "recently saved" list for an
action they did not take. Still one row **and the same `createdAt`** — a row count alone passes for
an upsert that overwrites it.

Deleting one that was never saved is a 204, and the scenario also sends an id that is not an entry
at all: the handler never resolves the entry, so a route that 500s on a malformed id is what that
row catches.

## 🔴 AC 4 — the completion figure has to be seen to move

A percentage cached on the row would drift the first time anything wrote a name by another path, and
a stale number looks exactly like a fresh one. The scenario writes two name fields **directly to the
row** — not through `PATCH /me/profile`, which would pass for a figure recomputed by that handler —
and requires the second reading to be larger.

It also pins that 100 is reachable. The figure used to include _whether the person had a case_, so
somebody who had answered every question was shown 75% with no way up except to start a legal
matter. That was removed in M58 T58.6 and this is the assertion that keeps it removed.

## Two decisions recorded because the opposite reading is equally plausible

- **`ids: []` marks everything**, because the repository narrows only for a non-empty array. A
  client sending its current filter would otherwise discover this in production.
- **A saved article whose entry has been deleted drops out of the list** rather than rendering
  untitled. Invisible to any test that never deletes an entry.

## Every 🔴 scenario was proved able to fail

Eleven sabotages, each applied at an anchor asserted unique, each restored with
`git checkout -- <path>` and the tree verified clean after every one.

| #   | What was broken                                                                | What went red                                                  |
| --- | ------------------------------------------------------------------------------ | -------------------------------------------------------------- |
| 1   | `markNotificationsRead` drops `userId` from its `where`                        | S3 — another account's id is ignored, not marked (AC1)         |
| 2   | `markNotificationsRead` stops skipping rows already read                       | S2 — re-posting the same ids changes nothing further (AC1)     |
| 3   | `saveArticle`'s upsert writes `update: { createdAt: new Date() }`              | S2 — saving twice does not move the timestamp (AC2)            |
| 4   | `removeSavedArticle` scoped by the article alone                               | S3 — removing does not reach another account's save            |
| 5   | _(withdrawn — see below)_                                                      | —                                                              |
| 6   | the dashboard's unread badge counts the rows it returned                       | S4 — the count is not truncated with the list                  |
| 7   | `saveArticleForUser` loses its `PUBLISHED` gate                                | S3 and S4 — a draft, a deleted entry and an unknown id         |
| 8   | `listUserNotifications` not scoped to the caller                               | S3 (feed, AC3) **and** S2 (dashboard, AC3)                     |
| 9   | `countUnreadNotifications` counts everybody's unread                           | S3 (feed), S3 (mark-read), S2 (dashboard)                      |
| 10  | `countSavedArticles` counts every account's saves                              | S2 — dashboard, on `savedCount` alone                          |
| 11  | the notification mapper nests the stored `readAt` inside the open `data` field | S4 — the raw body carries the timestamp the wire shape forbids |

**Sabotage 5 is withdrawn rather than reported as a passing scenario**, and the reason is the shape
the lane contract warns about. It aimed the dashboard's feed at "the oldest user in the table" —
which in every one of these scenarios _is the caller_, because the test creates its own actor first.
The string replacement applied at a unique anchor and the suite stayed green, which reads exactly
like "the guard does not catch this" and would have cost a correct test. The check that a sabotage
**landed** does not check that it **changed behaviour**; sabotages 8–10 are the same leak written so
that it points somewhere the caller is not.

## The open-field audit, and the one assertion it strengthened

The coordinator asked whether any absence assertion in this bundle rests on a **response schema**
rather than on the mapper it appears to test — the inverse of the buyer's-library case, where a leak
was held one layer above where the test pointed. It does not. All ten original sabotages are service
or repository sabotages, and every leak claim here is written over the whole serialised body:
`me-dashboard.test.ts` compares `res.body` against another account's notice text and its id, on a
response that has no schema to strip a stray field in the first place.

One assertion was weaker than that bar and has been raised. `readAt` is a timestamp on the row and a
boolean on the wire, and the scenario checked the wire shape key by key with `not.toHaveProperty`.
The neighbouring `data` field is declared `{}` — unconstrained, so nothing serialises it — and a
key-by-key check walks straight past a timestamp nested inside it. The scenario now also asserts over
the raw body, and sabotage 11 above is the proof: nesting `readAt` into `data` turns it red, where
before it stayed green.

That is a shape claim rather than a leak claim, so no shipped evidence was weak. It is recorded here
because the distinction is only obvious once someone has looked.

## Fast check

| Command                                  | Result                    |
| ---------------------------------------- | ------------------------- |
| `npm run typecheck`                      | clean, all four tsconfigs |
| `npx vitest run test/endpoint/dashboard` | 1 file, 39 passed         |
| `npx vitest run test/endpoint/_meta/`    | 21 files, 146 passed      |

No benchmark (rule 7) — `perf: pending` in all seven scenario documents.

## Issues filed, scenarios skipped

None, and none. Every scenario in this bundle runs, and nothing found here rose to a defect: the two
readings recorded above are decisions the code makes deliberately and states, not bugs. The four
issues from this lane's earlier bundles (#870, #879, #893, #894) are unaffected by this branch.

No file under `src/` is changed by this branch.
