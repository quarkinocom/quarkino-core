---
id: PATCH /admin/ugc/{id}/private
auth: admin
feature: "—"
test: test/endpoint/admin/ugc-moderation.test.ts
dependsOn:
  - GET /admin/ugc/{id}
settings: []
i18n: n/a
notes: "✅ #958 fixed in wave 8 — the twin of the moderate write now busts the same cache. Hiding a review takes it out of the list read AND off the cached product page's aggregate."
---

# PATCH /admin/ugc/{id}/private — scenarios

- **Auth:** admin · **Permission:** `ugc.edit` · **Feature:** none
- **Depends on:** `GET /admin/ugc/{id}`
- **Test:** `test/endpoint/admin/ugc-moderation.test.ts`

## Two writes, one predicate, one cache bust

`isPrivate` sits beside `status` inside `APPROVED_PUBLIC`, so setting it moves exactly the same
public surfaces a moderation decision moves: the comment list, the review list, the rating summary
and the per-star breakdown. `moderateUgc` says so and acts on it:

```ts
// A decision changes what the public page's aggregate shows — bust its cache.
await bustContentPagesForEntry(post.entryId);
```

`setUgcPrivate`, twenty lines below, changed the same aggregate and did **not** bust. The composed
page lives for up to an hour (`TTL_SECONDS = 3600`), so a moderator who hid a one-star review during
a dispute kept publishing its rating on the product page until the key expired or some other write on
the same entry happened to bust it. That was #958, fixed in wave 8 — and the census that found its
root found four more writes with the same omission, listed in
`docs/milestones/wave8-content-notifications.md` §12.4. The standing rule is
`test/endpoint/_meta/cache-invalidation-sites.test.ts`.

**The scenario had to warm the cache first.** A cache-invalidation test written against a cold cache
passes whatever the code does, because the first read after the write rebuilds from the database
either way. So the test reads the page, then writes, then reads again, and asserts the second read
is stale — and it proves the cache is the mechanism by forcing a bust from the neighbouring route
and watching the same page correct itself in the next request.

## What the toggle is for

A private post is invisible to the public and visible to moderators, at any status. It is the "take
this down while we look at it" control, distinct from a rejection: rejecting is a decision the
author is emailed about, privatising is not. The scenarios keep them apart by asserting the audit
action — `ugc.privacy_changed`, carrying only `{ isPrivate }` — and by asserting no author
notification is sent.

Privatising a PENDING post answers `200` and changes nothing anyone can see, which is right: the
column is set for when the post is later approved.

## A moderator never makes public what the author kept private — F-074

`isPrivate` has two writers: the author hiding their own post, and a moderator taking one down for
review. One boolean could not say which, so a moderator's "un-hide" restored posts their authors had hidden
on purpose. The new column `UgcPost.authorPrivate` records the author's choice (migration
`20261217100000_ugc_posts_author_private`, backfilled to true for private posts no moderator ever toggled),
and the admin summary carries it as `authorPrivate`. `isPrivate: false` on a post whose author made it
private now answers 409 `ugc.author_kept_private`, changes nothing and writes no audit row; setting such
a post private again is 200. Test: "409 🔒 — never makes public a post its AUTHOR kept private (F-074)" in
`test/endpoint/admin/ugc-moderation.test.ts`.

## Scenarios

| #   | Given / When                                                                          | Then                                                                                                                              | Class        |
| --- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| 1   | An approved comment is privatised                                                     | 200; it disappears from `GET /content/{type}/{slug}/comments`                                                                     | `happy`      |
| 2   | The same comment is un-privatised                                                     | 200; it is back on the public read, unchanged                                                                                     | `happy`      |
| 3   | Either write, read back                                                               | the persisted `isPrivate`, and an `ugc.privacy_changed` audit naming the actor and the post                                       | `round-trip` |
| 4   | A PENDING post is privatised                                                          | 200; nothing on the public read moves, and the column is set                                                                      | `round-trip` |
| 5   | `{"isPrivate":"yes"}`                                                                 | 400 `REQUEST_VALIDATION`, `details.fields.isPrivate` = "Must be of type boolean."                                                 | `validation` |
| 6   | Body omits `isPrivate`                                                                | 400 `REQUEST_VALIDATION` naming the field as required                                                                             | `validation` |
| 7   | An id no post has, and a soft-deleted post                                            | 404 both times                                                                                                                    | `notfound`   |
| 8   | No cookie, then a garbage token                                                       | 401 both times                                                                                                                    | `unauth`     |
| 9   | An admin holding `content:manage` only                                                | 403 `FORBIDDEN`                                                                                                                   | `forbidden`  |
| 10  | The response body                                                                     | carries no `passwordHash`, `twoFactorSecret`, `recoveryCodes` or token                                                            | `pii`        |
| 11  | 🔴 The product page is read, an approved review is privatised, the page is read again | **should** show the new aggregate; today it serves the old average and count — `skip`, #958                                       | `round-trip` |
| 13  | 🔴 `isPrivate: false` on a post whose AUTHOR made it private (**F-074**)              | 409 `ugc.author_kept_private`; the row is unchanged and no `ugc.privacy_changed` audit is written; `isPrivate: true` on it is 200 | `conflict`   |
| 12  | 🔴 A moderator acting in A privatises one of B's posts                                | **should** 404; today 200 — `skip`, #957                                                                                          | `ownership`  |

**Not applicable.** `list`, `locale`, `ratelimit`, `feature-gate` — the last is pinned on the
queue for the whole surface.
