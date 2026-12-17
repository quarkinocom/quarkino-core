---
id: POST /content/{typeKey}/{slug}/comments
auth: public
feature: comments
test: test/endpoint/ugc/ugc-comments.test.ts
dependsOn:
  - GET /content/{typeKey}/{slug}/ugc-form
settings:
  - ugc_banned_words
  - ugc_max_links
  - ugc_pow_bits
i18n: field errors are message keys; the body is stored as typed
notes: "Optional auth: a member's identity comes from the account, a guest's from the matrix — and the SAME route answers 401, 403 or 201 depending on config."
perf:
  notBenchable: "rate-limited — 10 posts per 10 minutes per IP; a load test measures the limiter"
---

# POST /content/{typeKey}/{slug}/comments — scenarios

- **Auth:** optional (`authenticateOptional`) — see below, this is the whole shape of the endpoint
- **Feature:** `comments`, gated in `onRequest` ahead of validation
- **Test:** `test/endpoint/ugc/ugc-comments.test.ts`

## One route, four different contracts, chosen by configuration

Nothing about this endpoint is fixed by the route. `config.ugc` on the content type decides whether
a guest may post at all, which identity fields are collected, whether a fresh post is published
immediately or held, how deep a reply may go, and whether the author may mark it private. The plan
is computed by one pure function, `resolveCollectionPlan`, and the same function feeds the form view
the client renders — which is what keeps the form and the write agreeing.

The consequence for testing is that a single "happy path" proves almost nothing. The scenarios below
post the same comment under **four** configurations and assert that the answer differs: a member on a
manual-moderation type is held, a guest on an auto-moderation type is published, a guest on a
`requireLogin` type is refused **401**, and a guest on an `allowGuests: false` type is refused **403**.
The 401/403 split is the interesting half: both are "you may not post", and only one of them is
fixable by signing in.

## Sanitisation is a storage property, not a response property (AC 2)

The body is stored **twice** — `bodySource` exactly as typed, and `bodyHtml` after the sanitiser.
That is the design: the source survives for moderation and for an edit, and only the rendered copy is
ever served. So the assertion has to be made against the **row**, not the 201. A test that only reads
the response would still pass if the sanitiser ran on the way out, which would leave a stored script
payload for every other reader of that table.

The scenario posts `<script>`, an `<img onerror=…>`, a `javascript:` link and an `<iframe>`, then
checks the persisted `bodyHtml` for all four, and checks `bodySource` is byte-identical to what was
sent. `bodyFormat: "html"` is the sharp case; `plain` escapes first, so a `plain` payload proves less.

## The status the author is shown is not always the status stored

A post caught by the spam screen — a banned word, too many links, or an identical body from the same
author within 24 hours — is stored `SPAM` and reported to the author as the status a clean post on
the same surface would have had: `PENDING` under manual moderation, `APPROVED` under auto. That is
deliberate anti-oracle behaviour, and it is the reason a "did my duplicate get through" scenario
asserts the **row** is `SPAM` while the response matches the clean post's. Asserting the response
alone would read as the duplicate having been accepted normally.

🔴 Until #1104 the response said `PENDING` whatever the moderation. On an auto-moderated surface a
clean post comes back `APPROVED`, so the duplicate's `PENDING` was the announcement the mask exists
to prevent — and S10 asserted it as the absence of an oracle.

## Not the standard error envelope: 428

When `ugc_pow_bits > 0` the handler answers `{ error: "POW_REQUIRED", challengeRequired, powChallenge }`
— not the `{ error: { code, message } }` envelope every other status uses on this route. It is pinned
here rather than treated as a defect because the challenge has to carry its own fields and the shape
is already consumed by the storefront; the point of writing it down is that the next person to
generalise the envelope knows this one exists.

## 🔒 A members-only entry, or another storefront's, is a 404 here (F-054)

A comment post reads the entry through the same gate the entry's own page uses
(`findReadableEntry` in `content-read.service.ts`): a published entry whose `data.requires_entitlement` the reader does not hold,
and an entry that belongs to another organisation's storefront, answer **404** in the standard
envelope, byte-identical to an unknown slug. It used to answer 200 for both, so the page was closed
and its satellite stayed open. Nothing is stored on a refusal. A member whose entitlements open the page reads this surface
too. Same gate as the read of the thread, which `test/endpoint/public/members-only-entry-surfaces.test.ts` proves.

## Scenarios

| #   | Given / When                                                                                           | Then                                                                                           | Class        |
| --- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- | ------------ |
| S1  | A member posts on a `moderation: manual` type                                                          | 201, `status: "PENDING"`, the row carries the account's name and email — not the body's        | happy        |
| S2  | A **different input**: a guest posts on a `moderation: auto` type supplying the required matrix fields | 201, `status: "APPROVED"`, and it is visible in the public listing at once                     | happy        |
| S3  | `bodySource` omitted, then an undeclared property sent                                                 | 400 `REQUEST_VALIDATION` with `details.fields` naming it                                       | validation   |
| S4  | A guest omits a required matrix field, then sends `authorEmail: "not-an-email"`                        | 422 `VALIDATION_FAILED` with a field map — a _different_ mechanism from S3                     | validation   |
| S5  | `requireLogin: true`, no credentials, then a garbage token                                             | 401 both times, and no `details.fields` — the guard runs before the schema                     | unauth       |
| S6  | `allowGuests: false` as a guest; then `submitActive: false` for a member                               | 403 both, with different message keys                                                          | forbidden    |
| S7  | An unknown type key, an unknown slug, a type with no `config.ugc`, and a DRAFT entry                   | 404 in the standard envelope, four times, never a 500                                          | notfound     |
| S8  | A member posts, then the row is read back                                                              | `bodySource`, `bodyHtml`, `entryId`, `userId`, `ip` and `status` all as expected               | round-trip   |
| S9  | 🔴 `bodyFormat: "html"` carrying script, `onerror`, `javascript:` and an iframe                        | the stored `bodyHtml` contains none of them; `bodySource` is byte-identical to the input       | round-trip   |
| S10 | 🔴 The same body posted twice by the same author (auto)                                                | both 201 with the same status; the **second row** is `SPAM`, and only the first is public      | conflict     |
| S11 | A `parentId` belonging to another entry's comment; then a reply past `maxDepth`                        | 404, then 400 naming the depth                                                                 | notfound     |
| S12 | 🔴 The 201 body, over the whole serialised response                                                    | no `authorEmail`, no ip, no user agent, no user id — there is no response schema to strip them | pii          |
| S13 | The `comments` feature is turned off                                                                   | 404 on this route while `POST …/reviews` still answers                                         | feature-gate |
| S14 | Eleven posts from one address inside the window                                                        | 429 in the standard envelope                                                                   | ratelimit    |
| S15 | 🔒 a members-only entry as a non-member; a public entry on another storefront (F-054)                  | 404, and no comment row                                                                        | feature-gate |

**Not applicable:** `ownership` — a comment is created, not addressed; the ownership question on this
surface is the attachment, and it lives on `POST …/ugc-attachment`. `list` — not a collection.
`locale` — the locale selects the _entry_, and that behaviour is asserted on the read side where a
missing translation is observable.
