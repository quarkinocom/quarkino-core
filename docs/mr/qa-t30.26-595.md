# T30.26 — Public UGC: comments, reviews & attachments

Endpoint QA for the five routes of issue #595 — the user-submitted content surface on a public page.

`docs/endpoints/scenarios/ugc/*` (five) · `test/endpoint/ugc/{ugc-comments,ugc-reviews,ugc-attachment}.test.ts`
— 64 scenarios, one of them deliberately skipped against a filed defect.

## What was already there, and why these are still new files

The "Current state" line was right that none of the five had a scenario document, and it was also
right that all five are reached from `test/integration/ugc-*.test.ts` — eight files, 2,131 lines,
covering the T24 authoring and read **flows**. Those are flow tests and they stay: they own the spam
screen, the proof-of-work gate, the reaction concurrency lock and the moderation lifecycle, and this
bundle does not re-assert any of them.

What they do not do is walk one endpoint through its status classes, which is why a bundle-level 403
is asserted here for the first time on four of the five routes, and why the two 404-producing
configurations (a type with no `config.ugc`, a draft entry) had never been sent at any of them.

## 🔴 Two defects filed

**[#898](../../../../issues/898) — a guest can attach any private asset to a comment (AC 4).**
`resolveAttachment` guards ownership with `if (actor.userId && asset.createdById && …)`. Both
operands are conditional and each condition is a hole: an unauthenticated poster skips the check
entirely, and an asset uploaded by a guest has no owner to compare against. The lookup is
`findAssetById`, so the reachable id space is every private asset in the instance — case documents,
data exports, private media — not just UGC attachments.

The member-to-member case, which is the one that looks like the test, **is** enforced and is asserted
in S5. S6 is the guest case; it is `it.skip` with the issue linked, per the rule against rewriting a
scenario until it passes. Un-skipping it reproduces: 201, `status: "APPROVED"`, and the post row
carrying somebody else's asset.

**[#899](../../../../issues/899) — display off withdraws the review list and keeps the stars.**
`getPublicReviews` computes the rating aggregate before it checks `displayActive` and returns it
either way; `getPublicComments`, three lines away, returns nothing at all in the same state. An
operator switching display off to take reviews down still publishes the average and the per-star
breakdown. Filed as a decision to be recorded rather than a fix to be made — a product page showing
stars without a list is an ordinary design, and nothing says which was meant.

## 🔴 The sanitiser is a storage property (AC 2)

The body is stored twice: `bodySource` exactly as typed, `bodyHtml` after the allow-list. So the
assertion has to be made against the **row**. A test reading only the 201 would pass just as well if
the sanitiser ran on the way out — which would leave a stored script payload for every other reader
of that table, including the moderation queue and the admin panel.

The scenario posts `<script>`, an `onerror` handler, a `javascript:` href and an `<iframe>` with
`bodyFormat: "html"` — the sharp format, since `plain` escapes first and proves much less — then
checks the persisted html for all four and checks `bodySource` is byte-identical to the input.

## 🔴 One route, four contracts, chosen by configuration

Nothing about the posting endpoints is fixed by the route: `config.ugc` decides whether a guest may
post, which identity fields are collected, whether a fresh post is published or held, how deep a
reply may go. So a single happy path proves almost nothing, and almost every scenario here carries
its **own** content type. The same comment is posted under four configurations and the answer differs
each time — 201 held, 201 published, 401, 403 — and the 401/403 split is the half worth having: both
mean "you may not post", and only one of them is fixable by signing in.

The same shape produced the one scenario that failed for a reason worth keeping: **pre-fill is per
field, not per actor.** An account with no name on it is asked for a name exactly like a guest, while
its email is still taken from the account and never re-asked. A fixture whose members all have names
would never have shown it.

## 🔴 AC 3, and the half of it that is not enforced

One review per user per entry is `if (actor.userId && await userHasReviewOnEntry(…))`. A **guest**
review is not counted and cannot be — there is no identity to count — so on an `allowGuests` type the
same person may leave any number, each landing in the aggregate once approved.

Recorded and **pinned by a scenario** rather than filed: keying a guest on email invites a typo to
lock a legitimate reviewer out and an attacker to enumerate who has reviewed, and keying on IP
punishes a household. Both alternatives are worse. The row exists so that a future change here is a
decision somebody made, not a gap somebody missed.

## The aggregate is two more queries with the same four-part filter

`{ average, count, breakdown }` comes from an `aggregate` and a `groupBy`, each independently
repeating approved + not private + not deleted + rating-not-null. That is exactly where a moderation
rule goes missing on one side only, and the symptom is a star average that counts a held review while
the list below it does not. Every review scenario asserts the list **and** all three summary fields
against the same fixture, and `count` is separated from `total` on purpose: a star-less review is
listed and must not drag the average, and the two numbers agree in any fixture where every review
carries a rating.

## Two allow-lists in series on the upload

The per-type `config.ugc.attachmentMime` refuses first, in the service. The policy named by
`uploadPolicyKey` refuses second, inside `acceptUpload`, and the policy is the layer holding the
**size cap** and the magic-byte sniff. A test exercising only the first never touches the second, so
both are asserted — and the size scenario builds its own small-cap policy row rather than editing the
shared `ugc_attachment` one that other tests read.

`text/plain` is on the default document MIME list, so a "disallowed type" fixture reaching for a
`.txt` file is accepted and passes for the wrong reason. This cost time on T30.24; the refusal
fixture here is a real PNG, with real magic bytes.

## Recorded, not filed

- **The upload has no feature gate.** `POST …/comments` and `POST …/reviews` are gated on the
  `comments` and `reviews` features; `POST …/ugc-attachment` is not, so with both off an operator can
  still upload attachments for posts that cannot be created. Nothing is exposed by it — the asset is
  private and no read path serves it — but it is an inconsistency in a surface whose whole point is
  that it can be switched off.
- **The 428 is not the standard error envelope.** With `ugc_pow_bits > 0` the handler answers
  `{ error: "POW_REQUIRED", challengeRequired, powChallenge }` rather than `{ error: { code, message } }`.
  Pinned in the scenario document so the next person to generalise the envelope knows it exists.
- **The route's schema comments are stale**: `400` is annotated "magic-byte mismatch", and the
  mismatch actually answers **422** `MEDIA_UNSUPPORTED`. Not corrected in place — the comment is in a
  file this bundle does not own — but the scenario asserts what the route really does.
- **Display off is a 200 with an empty page, not a 404.** A 404 there would be indistinguishable from
  "this type takes no comments", which is a different operator decision with a different fix. Pinned,
  because the tightening looks obvious and would break any storefront that renders the section only
  when the call succeeds.

## 🔴 Three scenarios were green for the wrong reason, and the sabotages are what said so

The status code and the error code were not enough on the attachment refusals. Each of these files
is refused by **two** independent rules that answer with the identical `422 MEDIA_UNSUPPORTED`, so
deleting either one left the scenario passing:

| Scenario                                   | What it thought it proved          | What was also refusing it                                     |
| ------------------------------------------ | ---------------------------------- | ------------------------------------------------------------- |
| S7 — a PNG where the type allows only PDFs | the per-type `attachmentMime` list | the policy's own MIME list, one layer down                    |
| S8 — a PNG with no per-type list           | the policy's MIME list             | the policy's `allowedKinds: ["RAW"]`, since a PNG is an IMAGE |
| S10 — PNG bytes declared as a PDF          | the magic-byte sniff               | the sniffed `image/png` then failing the allow-list           |

All three now assert the refusal **message**, which is the only thing that separates the layers, and
all three go red under their own sabotage. The general shape is worth carrying: _a scenario that
asserts only the status of a refusal cannot tell which rule refused, and a system with defence in
depth will keep it green while the rule it names is deleted._

The size cap is the same shape without the fix, and deliberately so: `enforceOuterSize` and the
per-kind ceiling in `enforceDescriptor` are the same number for a policy with no `kindMaxBytes`, so
either alone holds and only removing **both** turns S9 red. Nothing observable distinguishes them —
same status, same code, same message, same parameter — so there is nothing for the scenario to
assert. It is recorded here instead: the guard that actually fires first is `enforceOuterSize`.

## Every 🔴 scenario was proved able to fail

Seventeen sabotages, each applied at an anchor asserted unique, each restored with
`git checkout -- <path>` and the tree verified clean after every one.

| #   | What was broken                                   | What went red                                                                      |
| --- | ------------------------------------------------- | ---------------------------------------------------------------------------------- |
| 1   | `renderBody` returns the raw html unsanitised     | comments S9 and reviews S10 — the stored body (AC2)                                |
| 2   | the public item map gains `authorEmail`           | S8 in both read suites — the contact fields                                        |
| 3   | `APPROVED_PUBLIC` stops filtering on status       | comments GET S3, reviews GET S3, comments S10 (AC1)                                |
| 4   | `displayActive` ignored on the comment read       | comments GET S6                                                                    |
| 5   | the one-review-per-member rule removed            | reviews S3 (AC3)                                                                   |
| 6   | `ratingSummary` stops asking about moderation     | reviews GET S3 — **the aggregate half only**, which is the scenario written for it |
| 7   | `ratingSummary` counts every review, rated or not | reviews GET S1, S3, S5, S6                                                         |
| 8   | the attachment ownership check removed            | attachment S5 (AC4)                                                                |
| 9a  | only the outer size check removed                 | _nothing_ — the per-kind ceiling holds                                             |
| 9   | only the per-kind ceiling removed                 | _nothing_ — the outer check holds                                                  |
| 9b  | both size checks removed                          | attachment S9                                                                      |
| 10  | the byte/declared-type check removed              | attachment S10 — **only after S10 asserted the message**                           |
| 11  | the duplicate screen ignored                      | comments S10 — the SPAM row behind a PENDING answer                                |
| 12  | the author's own DTO gains `authorEmail`          | comments S12 and reviews S11                                                       |
| 13  | the policy's MIME allow-list stops refusing       | attachment S8 — **only after S8 asserted the message**                             |
| 14  | the per-type attachment MIME list stops refusing  | attachment S7 — **only after S7 asserted the message**                             |
| 15  | an accepted upload is no longer private           | attachment S3, S4, S5                                                              |
| 16  | the post drops the attachment it was given        | attachment S4 (AC4)                                                                |
| 17  | the comment read loses its feature gate           | comments S13 and GET S11                                                           |

One run in this set reported four sabotages as harmless and was **wrong about all of them**: a
patch had left the attachment file with an unbalanced brace, so vitest counted 49 tests instead of
64 and reported them all passing. The file count is the tell — `Test Files 1 failed | 2 passed` sat
above a `Tests` line with no failures. A sabotage verdict is only as good as the proof that the
suite it ran against was the whole suite.

## Fast check

| Command                               | Result                        |
| ------------------------------------- | ----------------------------- |
| `npm run typecheck`                   | clean, all four tsconfigs     |
| `npx vitest run test/endpoint/ugc`    | 3 files, 63 passed, 1 skipped |
| `npx vitest run test/endpoint/_meta/` | 21 files, 146 passed          |

`npm run gen:inventory` re-run: all five rows complete and no further diff; the generated files were
reverted per the parallel-round rule. The scenario counts it derived:

| Endpoint                                        | Scenarios |
| ----------------------------------------------- | --------- |
| `POST /content/{typeKey}/{slug}/comments`       | 14        |
| `GET /content/{typeKey}/{slug}/comments`        | 11        |
| `POST /content/{typeKey}/{slug}/reviews`        | 13        |
| `GET /content/{typeKey}/{slug}/reviews`         | 12        |
| `POST /content/{typeKey}/{slug}/ugc-attachment` | 15        |

No benchmark (rule 7). Both POST routes are rate-limited, so their documents carry a `notBenchable`
reason rather than `pending`; the upload does too, because a bench of it measures the bucket.

## Skipped

One scenario, `ugc-attachment.test.ts` S6, against [#898](../../../../issues/898). Nothing else.

No file under `src/` is changed by this branch.
