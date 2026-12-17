---
id: POST /content/{typeKey}/{slug}/ugc-attachment
auth: public
feature: "—"
test: test/endpoint/ugc/ugc-attachment.test.ts
dependsOn:
  - GET /content/{typeKey}/{slug}/ugc-form
settings: []
i18n: refusals are message keys with the offending type as a parameter
notes: "🔴 Two allow-lists in series — the type's own MIME list, then the upload policy's — and they answer with DIFFERENT status codes."
perf:
  notBenchable: "multipart upload to object storage — a bench measures the bucket, not the route"
---

# POST /content/{typeKey}/{slug}/ugc-attachment — scenarios

- **Auth:** optional, but governed by the same posting plan as the comment it will belong to
- **Feature:** `comments` or `reviews` — either one on keeps it open; both off is a 404 (F-085)
- **Test:** `test/endpoint/ugc/ugc-attachment.test.ts`

## An upload with no post to belong to yet

The client uploads first and references the returned `assetId` from the comment or review it then
submits. So for a window the asset exists owned by nobody's post, which is what AC 4's last clause is
about: an orphaned upload must not be attachable to somebody else's item.

The check that does this lives in the **poster**, not here:

```ts
if (actor.userId && asset.createdById && asset.createdById !== actor.userId) throw Forbidden;
```

Both operands were conditional, and each condition was a hole. A **guest** poster (`actor.userId`
undefined) skipped the check entirely, so any private asset id in the system could be referenced
from a guest comment — including assets belonging to other features. And an asset uploaded **by** a
guest (`createdById` null) could be claimed by any signed-in member. Filed as
[#898](../../../../issues/898).

The member-to-member case — the one AC 4 names — **was** enforced, and that is exactly what made
the pair look covered: S5 was green the whole time, and it is the only one of the three shapes the
expression could see.

## Fixed in W6.23, by the rule the form door needed too (#910)

`resolveAttachment` now calls `assetReferenceRefusal` (`src/services/media/asset-intent.ts`), which
is the same rule an unauthenticated form submission's FILE value goes through. Two doors, one room,
one answer:

1. **The intent.** The upload records what it was for — `ugc_attachment:<entryId>` — when the bytes
   are accepted. An attachment uploaded for another entry is refused (S6c), and so is any asset
   that came through a door which declares no intent at all: the media library, a case document, an
   import.
2. **The actor.** Symmetric, and _nobody_ is an actor: a guest may reference only an unowned asset
   (S6), a member only their own (S5, S6b). Neither half is conditional any more.
3. **The spend.** Single-use (S6d) — the one bound that applies to two anonymous visitors, whom no
   ownership rule can tell apart.

This surface keeps its own vocabulary: a 403 `ugc.that_attachment_isn_t_yours` for a reference that
is not yours, and the 400 `ugc.invalid_attachment` for something that is not an attachment at all.
The rule is shared; the phrasing is the caller's, because these scenarios pin it and the form door
deliberately gives one message for every reason.

## Two allow-lists, in series, with different answers

1. `config.ugc.attachmentMime`, when the type sets one, is checked in the service → **422**
   `MEDIA_UNSUPPORTED` naming the type.
2. The upload policy named by `config.ugc.uploadPolicyKey` (default `ugc_attachment`) is enforced
   inside `acceptUpload`: its own MIME list, its byte cap, its allowed kinds, and a magic-byte sniff
   of the actual content.

A test that only exercises the first never touches the policy, and the policy is the layer holding
the size cap. Both are asserted, and the size scenario points the type at a **purpose-built policy
row** with a small cap rather than editing the shared `ugc_attachment` row, which other tests read.

The route's own schema comments are stale on this point: they annotate `400` as the "magic-byte
mismatch" answer, and the mismatch is in fact a **422** `MEDIA_UNSUPPORTED` from `resolveStoredMime`.
Written down rather than corrected in place, because the comment is in a lane this bundle does not
own; the scenario asserts the status the route actually gives.

🔴 `text/plain` is in the default document MIME list. A "disallowed type" fixture that reaches for a
`.txt` file is accepted and the scenario passes for the wrong reason — this cost time on T30.24 and
is why the refusal fixture here is a real PNG.

## Scenarios

| #   | Given / When                                                                          | Then                                                                          | Class        |
| --- | ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------ |
| S1  | A member uploads a PDF to a type whose matrix collects an attachment                  | 201 `{ assetId, mimeType, originalName }`                                     | happy        |
| S2  | A **different input**: a guest uploads a CSV on an `allowGuests` type                 | 201, and the asset's `createdById` is null                                    | happy        |
| S3  | 🔴 The asset row after S1                                                             | private, kind `RAW`, `createdById` the member, and the bytes are in the store | round-trip   |
| S4  | 🔴 The asset is then referenced from that member's comment                            | the post row's `attachmentAssetId` is the asset — the link AC 4 asks for      | round-trip   |
| S5  | 🔴 A **second member** references the first member's asset (AC4)                      | 403, and no post row is created                                               | ownership    |
| S6  | 🔴 A **guest** references a member's asset (#898, one unowned side)                   | 403, and no post row                                                          | ownership    |
| S6b | 🔴 A **member** claims a guest's upload (#898, the other side)                        | 403 — `createdById` null used to skip the comparison entirely                 | ownership    |
| S6c | 🔴 The uploader references it on ANOTHER entry (#910)                                 | 403 — the actor is identical, so only the intent can refuse it                | ownership    |
| S6d | 🔴 The same attachment referenced by a second comment (#910)                          | 403, and the post that used it keeps it                                       | ownership    |
| S7  | A PNG where the type's list allows only PDFs                                          | 422 `MEDIA_UNSUPPORTED` naming `image/png`                                    | validation   |
| S8  | A PNG where the type sets no list, so only the policy applies                         | 422 — the second allow-list, reached only when the first is absent            | validation   |
| S9  | 🔴 A file over the policy's cap, using a purpose-built small-cap policy               | 422, and no asset row                                                         | validation   |
| S10 | PNG bytes sent as `application/pdf`                                                   | 422 `MEDIA_UNSUPPORTED` — the sniff, which neither allow-list would catch     | validation   |
| S11 | No file part at all in the multipart body                                             | 400 `media.file_required`                                                     | validation   |
| S12 | A type whose matrix has no attachment field                                           | 400, naming that attachments are not accepted here                            | forbidden    |
| S13 | `requireLogin: true` as a guest; then `submitActive: false`                           | 401, then 403 — the poster's plan, applied to the upload                      | unauth       |
| S14 | Unknown type, unknown slug, a non-UGC type, a draft entry                             | 404, four times                                                               | notfound     |
| S15 | 🔴 The 201 body and the audit row                                                     | the body carries no storage key or bucket; the audit row names the entry      | pii          |
| S16 | 🔒 a members-only entry as a non-member; a public entry on another storefront (F-054) | 404, and no asset row                                                         | feature-gate |
| S17 | 🔒 comments and reviews both off (F-085, S13b)                                        | 404; with either one on, the upload is accepted                               | feature-gate |
| S18 | 🔒 the 21st upload inside ten minutes from one address (F-085, S13c)                  | 429 in the standard envelope                                                  | ratelimit    |

**Not applicable:** `list` — not a collection. `conflict` — two identical uploads are two assets by
design; deduplication is the storage layer's business, not this route's. `feature-gate` — covered by S17, not repeated here. `locale` — the locale selects the entry only.
`ratelimit` — covered by S18.
