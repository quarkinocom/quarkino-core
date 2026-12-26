---
id: POST /content/{typeKey}/{slug}/reviews
auth: public
feature: reviews
test: test/endpoint/ugc/ugc-reviews.test.ts
dependsOn:
  - GET /content/{typeKey}/{slug}/ugc-form
settings:
  - ugc_banned_words
  - ugc_max_links
  - ugc_pow_bits
  - reviews_rating_only
i18n: rating errors carry the configured scale as a parameter
notes: "One review per user per entry — enforced only for a SIGNED-IN author, because a guest has no identity to count."
perf:
  notBenchable: "rate-limited — 10 posts per 10 minutes per IP; a load test measures the limiter"
---

# POST /content/{typeKey}/{slug}/reviews — scenarios

- **Auth:** optional
- **Feature:** `reviews` — independent of `comments`, and the pair is asserted both ways
- **Test:** `test/endpoint/ugc/ugc-reviews.test.ts`

## The same handler as a comment, with three differences

`createPost` serves both kinds. What a review adds: the rating may be **required** (config), the
rating is validated against a configurable **scale** rather than a fixed 1–5, and one signed-in user
may leave **one** review per entry. What a review loses: it cannot be threaded — a `parentId` on a
review is a 400, not a silently ignored field.

Sharing a handler is the reason the scenarios re-assert the shared behaviour rather than trusting the
comment file: a change made "for comments" lands here too, and the two files are what would catch it
going wrong in only one of them.

## AC 3, and the half of it that is not enforced

The one-per-entry rule is `if (actor.userId && await userHasReviewOnEntry(…)) → 409`. A **guest**
review is not counted, and cannot be: there is no identity to count. On a type configured
`allowGuests: true` the same person can therefore leave any number of reviews, each of which lands in
the rating aggregate once approved.

This is a decision, with its sources, in
[D-015](../../../decisions/D-015-guest-reviews-are-not-counted-by-person.md) (#262): the alternatives are
worse and were considered. Keying on
email invites a typo to lock a legitimate reviewer out and an attacker to enumerate who has reviewed;
keying on IP punishes a household. The scenario **pins** the current behaviour — a guest posting
twice is two 201s — so that if someone later adds a guest-side rule, this row is the one that says a
decision was made here, not that it was overlooked.

## Scale is configuration, so the boundary is not 5

`assertRatingInRange` refuses anything outside `1 … config.rating.scale`. The scenarios use a type
with `scale: 10` and check 10 is accepted and 11 refused — a fixture with the default scale of 5
would pass against a hard-coded `> 5` check and prove nothing about the configuration being read.

## 🔒 A members-only entry, or another storefront's, is a 404 here (F-054)

A review post reads the entry through the same gate the entry's own page uses
(`findReadableEntry` in `content-read.service.ts`): a published entry whose `data.requires_entitlement` the reader does not hold,
and an entry that belongs to another organisation's storefront, answer **404** in the standard
envelope, byte-identical to an unknown slug. It used to answer 200 for both, so the page was closed
and its satellite stayed open. Nothing is stored on a refusal. A member whose entitlements open the page reads this surface
too. Same gate as the read of the list, which `test/endpoint/public/members-only-entry-surfaces.test.ts` proves.

## Scenarios

| #   | Given / When                                                                          | Then                                                                              | Class        |
| --- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------ |
| S1  | A member posts a review with a rating on a `moderation: auto` type                    | 201 `APPROVED`, the row carries the rating and the account's identity             | happy        |
| S2  | A **different input**: a guest, on a scale-10 type, rating 10, no title               | 201, and the row's rating is 10                                                   | happy        |
| S3  | 🔴 The same member reviews the same entry twice (AC3)                                 | 409 in the standard envelope; still exactly one row                               | conflict     |
| S4  | 🔴 A guest reviews twice on an `allowGuests` type                                     | two 201s — the rule is identity-bound, and this row is the record of that         | conflict     |
| S5  | `rating: 11` on a scale-10 type; then `rating` omitted where it is required           | 422 with a field map, twice                                                       | validation   |
| S6  | `bodySource` omitted; an undeclared property; `parentId` on a review                  | 400, 400, 400 — the last naming that reviews cannot be threaded                   | validation   |
| S7  | `requireLogin: true` with no credentials, then with a garbage token                   | 401 twice, with no `details.fields`                                               | unauth       |
| S8  | `allowGuests: false` as a guest; `submitActive: false` as a member                    | 403 twice                                                                         | forbidden    |
| S9  | Unknown type, unknown slug, non-UGC type, draft entry                                 | 404, four times                                                                   | notfound     |
| S10 | 🔴 A review posted, then read back from the row (AC2 for this kind)                   | `bodySource` verbatim, `bodyHtml` sanitised, `kind: "REVIEW"`, `rating` persisted | round-trip   |
| S11 | 🔴 The 201 body over the whole serialised response                                    | no email, ip, user agent or user id                                               | pii          |
| S12 | The `reviews` feature off, then `comments` off instead                                | 404 here and 200 there, then the reverse                                          | feature-gate |
| S13 | Eleven posts from one address inside the window                                       | 429                                                                               | ratelimit    |
| S14 | 🔒 a members-only entry as a non-member; a public entry on another storefront (F-054) | 404, and no review row                                                            | feature-gate |

## A rating with no text (`reviews_rating_only`, off by default)

With the setting on, a signed-in customer may send only a `rating`, with no `bodySource` and no
`title`. That review is moderated as the type says, as one with text is: it moves the average all
the same, so where reviews wait for approval it waits too, and is in neither the list, the average
nor the breakdown until a moderator approves it; where they are published as they come, it is live
at once. Only the content checks (banned words, links, a duplicate text) have nothing to read on it.
It is one review per account as any other. A guest's rating, a
rating with a title, and a rating while the setting is off are refused 422 `validation.failed`
naming `bodySource`. A body with neither text nor rating is the schema's 400, as it always was.
Held in `test/endpoint/ugc/ugc-reviews-purchase.test.ts`.

| #   | Given / When                                                                                                                            | Then                                                                                                                                                                    | Class                  |
| --- | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| R1  | setting off; a member sends only a rating; then nothing                                                                                 | 422 naming `bodySource`; 400 `REQUEST_VALIDATION`                                                                                                                       | `validation`           |
| R2  | setting on, manual moderation; a member sends only a rating, another a rating and text; a moderator approves the first; the first again | both `PENDING`, the rating with an empty body, and the product shows no review and no average; once approved, the rating is listed and the average is 4; the repeat 409 | `happy` · `round-trip` |
| R3  | setting on; a guest's rating, a member's rating with a title, nothing                                                                   | 422 naming `bodySource` twice; 400                                                                                                                                      | `validation`           |
| R4  | setting on, auto moderation; a member sends only a rating                                                                               | `APPROVED`, listed and counted at once                                                                                                                                  | `happy`                |

**Not applicable:** `ownership` — nothing here is addressed by id; `list` — not a collection;
`locale` — the locale selects the entry, asserted on the read side.
