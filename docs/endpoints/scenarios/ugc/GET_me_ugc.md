---
id: GET /me/ugc/
auth: user
feature: "—"
test: test/endpoint/ugc/me-ugc.test.ts
dependsOn:
  - POST /content/{typeKey}/{slug}/comments
settings: []
i18n: n/a — the caller's own text, returned as stored
notes: "🔴 The total ignores the filter: `items` is filtered and `total` counts every post the caller has."
---

# GET /me/ugc/ — scenarios

- **Auth:** user, enforced by an `onRequest` hook on the whole prefix
- **Test:** `test/endpoint/ugc/me-ugc.test.ts`

## The one surface where a held post is visible to somebody

Everything the public read hides — pending, rejected, spam, private — the author sees here, which is
what makes T30.26 AC 1 provable with two actors at all. The one exception is a **soft-deleted** post,
which is gone from this list too, and that asymmetry is worth pinning: `deletedAt` is not a
moderation state, it is the author's own withdrawal.

`SPAM` is masked here, deliberately — an author told their post was caught for spam learns which of
their words did it. It is masked to what a **clean** post on the same surface would have been:
`PENDING` under manual moderation, `APPROVED` under auto. 🔴 Until #1104 this list masked it to a
hard-coded `PENDING` whatever the moderation, and under `auto` — where `PENDING` never happens
legitimately — that was an announcement rather than a mask. The list spans entries of different
types, so each row is masked by its own type's moderation, joined in the same query. The masking is
asserted as a comparison with a clean row in the same response, and so is the row underneath.

## 🔴 The total does not describe the list

```ts
const [items, total] = await Promise.all([
  listUgcPostsForUser(userId, page.skip, page.take, { filter: where, orderBy }),
  countUgcPostsForUser(userId), // ← no filter
]);
```

`countUgcPostsForUser` takes only a user id, so a request narrowed by `createdFrom`/`createdTo` gets
a filtered page and an unfiltered count. A client paging on `total` walks off the end of the result
set and reads empty pages, and the number itself is simply wrong. Filed as
[#900](../../../../issues/900); the scenario is written and `skip`ped with the link rather than
rewritten to assert the wrong number.

The sibling that gets it right is `listUserNotificationsPage`, which passes one `where` to both the
`findMany` and the `count` inside a single transaction.

## Two 400s, and only one of them is a field map

The query string is refused in two places. `sort` and `pageSize` are the schema's, and answer
`REQUEST_VALIDATION` with `details.fields` — the shape the panel renders inline. `createdFrom` is
parsed later by the list contract itself and answers a plain `BAD_REQUEST` naming the parameter in
the message, with no field map.

Worth pinning both rather than treating the difference as an inconsistency to tidy: the parser's
comment records that the implementation it replaced returned `undefined` for an unparseable date,
dropped the predicate, and answered **200 with the whole table**. A refusal in the wrong envelope is
a great deal better than that, and the scenario asserts the refusal happens before it asserts
anything about its shape.

## Scenarios

| #   | Given / When                                                                | Then                                                                                                                                                                        | Class      |
| --- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | The caller has a pending, an approved, a rejected and a spam post           | all four listed, with `SPAM` shown as `PENDING` (manual) and the row still `SPAM`                                                                                           | happy      |
| S1b | 🔴 Auto moderation: a clean post and a spam post                            | the spam row reads exactly as the clean one — `APPROVED` (#1104)                                                                                                            | happy      |
| S1c | 🔴 One list across an auto and a manual type                                | each spam row matches its own surface's clean row; the moderator's queue says `SPAM` for both                                                                               | happy      |
| S1d | A type that has since stopped accepting posts                               | still masked by the moderation it had, not by a disabled type's default                                                                                                     | happy      |
| S2  | A **different input**: `pageSize=1&page=2`, then `sort=createdAt` ascending | one item per page, in the opposite order, `total` unchanged                                                                                                                 | happy      |
| S3  | 🔴 Another account's posts exist alongside the caller's                     | only the caller's are listed, and none of the other's ids appear in the body                                                                                                | ownership  |
| S4  | A soft-deleted post of the caller's                                         | absent — `deletedAt` is a withdrawal, not a status                                                                                                                          | happy      |
| S5  | 🔴 `sort=nonsense`, `pageSize=101`, then `createdFrom=not-a-date`           | two 400s of **different codes**: `REQUEST_VALIDATION` with `details.fields` from the schema, and a plain `BAD_REQUEST` naming the parameter from the contract's date parser | validation |
| S6  | No credentials, then a garbage token                                        | 401, and no `details.fields`                                                                                                                                                | unauth     |
| S7  | An account that has never posted                                            | 200 `{ items: [], total: 0 }` with the page meta present                                                                                                                    | list       |
| S8  | 🔴 `createdFrom` narrowing to one of three posts                            | `items` is 1 and `total` should be 1; it is 3 — `skip`ped, see [#900](../../../../issues/900)                                                                               | list       |
| S9  | 🔴 The whole serialised body of a list carrying a post that recorded an ip  | no ip, no user agent, no account address                                                                                                                                    | pii        |

**Not applicable:** `forbidden` — there is no capability above "signed in" on your own posts; the
authorisation question here is ownership, which S3 covers. `round-trip`, `conflict` — no write.
`feature-gate` — the prefix carries no flag. `notfound` — the collection always exists.
`locale` — the caller's own text, stored once. `ratelimit` — not limited.
