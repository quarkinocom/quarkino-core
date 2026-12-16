---
id: GET /content/{typeKey}/{slug}/comments
auth: public
feature: comments
test: test/endpoint/ugc/ugc-comments.test.ts
dependsOn:
  - POST /content/{typeKey}/{slug}/comments
settings: []
i18n: "?locale selects the ENTRY translation, not the comments"
notes: "Display can be switched off without a 404 — an empty page is the answer, and that is not the same as 'this entry takes no comments'."
---

# GET /content/{typeKey}/{slug}/comments — scenarios

- **Auth:** optional — a signed-in viewer additionally gets `myReaction` on each item
- **Feature:** `comments`
- **Test:** `test/endpoint/ugc/ugc-comments.test.ts`

## Four ways a comment can be invisible, and only one of them is deletion

A comment is absent from this listing when it is `PENDING`, `SPAM`, `REJECTED`, soft-deleted, or
marked private — and the author still sees every one of those on `GET /me/ugc/` under its own status.
That is AC 1, and it is asserted with **two actors**: one posts, the other reads the public list, and
the author reads their own. A test with one actor cannot tell "hidden from the public" apart from
"hidden from everyone", which is a different product.

The `SPAM` case is the one worth writing explicitly: its author is told what a clean post on the
same surface would have been (#1104), so the only place the difference is observable is the absence
from this listing plus the row itself.

## Display off is an empty page, not a 404

`config.ugc.displayActive: false` returns `{ items: [], total: 0 }` with a 200. A 404 there would be
indistinguishable from "this content type does not take comments", which is a different operator
decision with a different fix. The scenario pins the 200, because an "obvious" tightening to 404
would be a silent contract break for any storefront that renders the section only when the call
succeeds.

## The response has no schema

`200: { type: "object", additionalProperties: true }`. Fastify strips nothing here, so the explicit
map in `ugc-read.service.ts` is the entire guard against a leak — and the fields it deliberately
drops are exactly the ones a UGC row is dangerous for: `authorEmail`, `authorMobile`, `authorTel`,
`ip`, `userAgent`, `userId` and the moderation `status`. The PII scenario therefore asserts against
the **raw body text**, with real values seeded, rather than checking keys on the parsed object.

## Scenarios

| #   | Given / When                                                                     | Then                                                                                    | Class        |
| --- | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------ |
| S1  | An entry with an approved root comment and an approved reply                     | 200, the reply nested under its root, `total` counting roots only                       | happy        |
| S2  | A **different input**: `sort=oldest`, and a second page via `page`/`pageSize`    | the order flips and the page carries the expected item                                  | happy        |
| S3  | 🔴 A pending, a rejected, a spam, a soft-deleted and a private comment (AC1)     | none appears; the author sees all of them on `GET /me/ugc/`                             | happy        |
| S4  | `pageSize=0`, `pageSize=101`, `page=0`, `sort=sideways`                          | 400 `REQUEST_VALIDATION` naming the field, four times                                   | validation   |
| S5  | An entry with no comments                                                        | 200 `{ items: [], total: 0 }` — an empty page, not a 404                                | list         |
| S6  | `displayActive: false` on a type that has approved comments                      | 200, empty, and the comments are still there in the database                            | list         |
| S7  | Unknown type key, unknown slug, a non-UGC type, a draft entry                    | 404 in the standard envelope                                                            | notfound     |
| S8  | 🔴 A comment whose author supplied an email, mobile and website, read as a guest | the raw body contains the name and the website and **neither** the email nor the mobile | pii          |
| S9  | The same read twice, the second with `If-None-Match`                             | 304 with an empty body                                                                  | happy        |
| S10 | `?locale=fa` against an entry translated to fa, then `?locale=zz`                | the fa entry's comments, then 404 — never a 500                                         | locale       |
| S11 | The `comments` feature is turned off                                             | 404 while `GET …/reviews` still answers                                                 | feature-gate |

**Not applicable:** `unauth`/`forbidden` — the endpoint is public by design; a signed-in viewer gets
strictly more (their own reaction), never less. `round-trip` — nothing is written. `conflict`,
`ownership` — no write, no owner. `ratelimit` — reads are not limited; the ETag plus a 30-second
`max-age` is the load control, and it is asserted in S9.
