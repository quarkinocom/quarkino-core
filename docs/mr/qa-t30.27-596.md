# T30.27 — My UGC, reactions & abuse reports

Endpoint QA for the five routes of issue #596 — what an author can do with their own submissions,
and the two cheap public actions.

`docs/endpoints/scenarios/ugc/*` (five) · `test/endpoint/ugc/{me-ugc,ugc-actions}.test.ts` —
50 scenarios, two of them skipped against filed defects.

## 🔴 Two defects filed

**[#901](../../../../issues/901) — the spam mask is defeated by the edit refusal.** A post caught by
the spam screen is stored `SPAM` and shown to its author as `PENDING`; `maskStatusForAuthor` exists
so a spammer gets no signal. But `editOwnPost` reads the **stored** status, so the same post that
reports itself pending refuses a `PATCH` with 409 while a genuinely pending post inside its window
returns 200. Submit a variant, attempt an edit, read the status code: that is a one-request oracle,
which is precisely what an automated poster needs to tune a payload against the filter.

**[#900](../../../../issues/900) — the total ignores the filter the items obey.** `listOwnPosts`
passes the resolved `where` to the `findMany` and calls `countUgcPostsForUser(userId)`, which takes
only a user id. A request narrowed by `createdFrom` gets a filtered page beside a count of
everything the caller has ever posted, so a client paging on `total` walks off the end of the set.
The sibling that gets it right is `listUserNotificationsPage`, one `where` to both halves in one
transaction.

Both scenarios are written to assert the **correct** behaviour and `skip`ped with the issue linked,
rather than inverted to pin the defect.

## AC 3 — the documented rule is refuse, and both halves of it are asserted

An edit is allowed only while the post is `PENDING` **and** inside `editWindowMinutes`. Either half
alone would pass a test that checked "an approved post cannot be edited", so the two are separate
scenarios: a post inside its window but already approved, and a post still pending whose window has
closed. A third covers `editWindowMinutes: 0`, where the guard is `windowMs <= 0 || elapsed > windowMs`
and the `<= 0` is the only thing that makes zero mean _never_ rather than _always_.

The refusals are also asserted to be **different from each other**. Two 409s that read alike are two
rules a client cannot tell apart, and one of them is fixable by the author waiting less next time.

## AC 4 — 404, and the other account's row is checked afterwards

Editing or deleting somebody else's post answers **404**, not 403, because a 403 confirms the id
exists. Both scenarios assert the status and then read the victim's row: body, status, `editedAt`
and `deletedAt` unchanged. A refusal that had already written something would otherwise look
identical from the outside.

## AC 1 — the rows are the assertion, not the counters

"Idempotent" and "replaces rather than accumulates" are claims about `ugc_reactions`; the numbers on
the post are a cache recomputed from it inside the same transaction, under a row lock. So every
reaction scenario asserts the row count for the (post, viewer) pair as well as the returned figures.
An implementation that incremented `likeCount` per call would return a plausible answer with one row
behind it; a `create` where the code has an `upsert` would leave two rows and a number that is right
until somebody recounts.

`value: 0` **deletes** the row rather than storing a zero, and that is asserted directly: a stored
zero keeps the pair alive and quietly changes what a future `groupBy` counts.

## AC 2 — the reporter is anonymous only if the tally is

One report per reporter is a unique constraint, not a read-then-write: `addReport` attempts the
insert and reads `P2002`. So the duplicate is proved by the row count and by the post's recomputed
`reportCount`, not by the 409 alone.

The second half needed a real fixture. The scenario reports as one account and then reads every
surface a member can reach — the public comment list, the public review list, the author's own
`/me/ugc/` — asserting the reporter's id, address and reason appear in none of them, **and** that no
`reportCount` does either. The count matters more than it looks: a visible tally lets an author
watch reports arrive and infer who has been reading.

## 🔴 The report budget belongs to the account, not the address

The first version of the rate-limit scenario sent twenty-one reports from twenty-one accounts behind
one address and was never limited. An authenticated route keys its limiter bucket by the **verified
actor**, falling back to the address only for a caller who has none — so an office or a campus does
not share a report budget, and twenty-one reports from one account are refused on the twenty-first.

That is the right behaviour. It is also invisible to a scenario that bursts from one address without
noticing whose session each call carried, and the sibling scenario on `react` passed from the start
only because it happened to reuse one viewer.

## Two 400s from one query string

`sort` and `pageSize` are refused by the schema, with `REQUEST_VALIDATION` and a `details.fields` map.
`createdFrom` is refused later by the list contract's own date parser, with a plain `BAD_REQUEST`
naming the parameter and no field map. Both are pinned rather than tidied, and the parser's own
comment says why it exists at all: the implementation it replaced returned `undefined` for an
unparseable date, dropped the predicate, and answered **200 with the whole table**.

## Recorded, not filed

- **Deletion is not idempotent at the API.** The second `DELETE` is a 404, because the soft-deleted
  post is invisible to its author too. Both readings are defensible for a DELETE; the scenario pins
  the one this code makes.
- **Delete is allowed at any status, edit is not.** The asymmetry is right and worth saying why: an
  edit after approval republishes text nobody moderated, while a withdrawal after approval removes
  something the author was entitled not to have said.
- **Reporting does not require public visibility; reacting does.** A held post 404s on `react` and
  accepts a `report`. Pinned — a held post is shown to its author and reachable from a moderator's
  link, and the id is not otherwise discoverable.
- **`POST /ugc/{id}/react` has a closed response schema**, unlike almost every other response on
  this surface. Where the others declare `additionalProperties: true` and strip nothing, here the
  schema is a genuine second guard. Worth knowing when reading the PII scenarios in this bundle.

## Every 🔴 scenario was proved able to fail

Fourteen sabotages, each applied at an anchor asserted unique, each restored with
`git checkout -- <path>` and the tree verified clean after every one. The **file** count was checked
alongside the test count on every run, after a bundle earlier in this lane spent three attempts
believing a suite that had failed to parse.

| #   | What was broken                                             | What went red                                                         |
| --- | ----------------------------------------------------------- | --------------------------------------------------------------------- |
| 1   | the own-list stops scoping to the caller                    | `GET /me/ugc/` S3                                                     |
| 2   | the own-post lookup stops scoping to the caller             | `PATCH` S7 and `DELETE` S5 (AC4)                                      |
| 3   | an edit stops asking whether the post was moderated         | `PATCH` S4 and S5 (AC3)                                               |
| 4   | the edit window stops closing                               | `PATCH` S5 and S6                                                     |
| 5   | an edit stops being dated                                   | `PATCH` S3                                                            |
| 6   | a soft delete becomes a hard delete                         | `DELETE` S2                                                           |
| 7   | the reaction counters are incremented instead of recomputed | `react` S2, S3, S4, S5 (AC1)                                          |
| 8   | a second reaction no longer replaces the first              | `react` S3 (AC1)                                                      |
| 9   | clearing a reaction zeroes the row instead of removing it   | `react` S4                                                            |
| 10  | you may react to anything that exists                       | `react` S8 **and** `report` S10 — the pinned asymmetry, from one edit |
| 11  | a duplicate report is accepted instead of refused           | `report` S2 (AC2)                                                     |
| 12  | the report threshold stops holding the post                 | `report` S6                                                           |
| 13  | the author's own DTO gains the report tally                 | `report` S5 (AC2)                                                     |
| 14  | the author's own DTO gains the address and the agent        | `GET /me/ugc/` S9 and `PATCH` S12                                     |

Sabotage 7 is the one worth reading twice. Incrementing `likeCount` instead of recounting turned
**four** scenarios red, including two that look like they are about something else — because every
reaction scenario asserts the rows and the cached counters against each other, rather than trusting
whichever number the response happened to carry.

## Fast check

| Command                               | Result                        |
| ------------------------------------- | ----------------------------- |
| `npm run typecheck`                   | clean, all four tsconfigs     |
| `npx vitest run test/endpoint/ugc`    | 2 files, 48 passed, 2 skipped |
| `npx vitest run test/endpoint/_meta/` | 21 files, 146 passed          |

`npm run gen:inventory` re-run: all five rows complete and no further diff; generated files reverted
per the parallel-round rule. The scenario counts it derived:

| Endpoint                | Scenarios |
| ----------------------- | --------- |
| `GET /me/ugc/`          | 9         |
| `PATCH /me/ugc/{id}`    | 12        |
| `DELETE /me/ugc/{id}`   | 8         |
| `POST /ugc/{id}/react`  | 10        |
| `POST /ugc/{id}/report` | 11        |

No benchmark (rule 7). Both action routes are rate-limited, so their documents carry a `notBenchable`
reason; the three `/me/ugc` routes are benchable and carry no `perf` key.

## Skipped

Two scenarios, both against filed defects and both asserting the behaviour the endpoint should have:
`GET /me/ugc/` S8 against [#900](../../../../issues/900), and `PATCH /me/ugc/{id}` S11 against
[#901](../../../../issues/901).

No file under `src/` is changed by this branch.
