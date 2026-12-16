---
id: POST /admin/ugc/{id}/reply
auth: admin
feature: "—"
test: test/endpoint/admin/ugc-moderation.test.ts
dependsOn:
  - GET /admin/ugc/{id}
settings: []
i18n: n/a
notes: "AC2. The public mapper is the only thing keeping the replying admin's id out of the storefront — the response schema is additionalProperties:true, so nothing is stripped on the way out. 🔴 #960 (a reply past maxDepth is accepted and never rendered), 🔴 #957 (cross-tenant)."
---

# POST /admin/ugc/{id}/reply — scenarios

- **Auth:** admin · **Permission:** `ugc.process` · **Feature:** none
- **Depends on:** `GET /admin/ugc/{id}`
- **Test:** `test/endpoint/admin/ugc-moderation.test.ts`

## AC2, and where the guard actually is

An official reply is stored with `userId` set to the acting administrator, `isOfficial: true`,
`authorName: null` and `authorEmail: null`. The public read must show it as staff and must not show
who the staff member is. Both halves hold, and the second one is held up by exactly one thing:
`toPublicItem` in `src/services/ugc/ugc-read.service.ts` is an explicit allow-list that never
mentions `userId`.

There is no second net. The public route declares
`200: { type: "object", additionalProperties: true }`, so `fast-json-stringify` strips nothing on
the way out. On the media bundle two tasks ago the equivalent leak assertion stayed green when the
mapper was sabotaged, because the response schema was doing the work — the lesson being that a leak
assertion over a serialised body tests whichever of the two layers exists. Here only one exists, so
the assertion tests the mapper, which is what AC2 is actually about. The sabotage in the test file
adds `userId` to `toPublicItem` and the scenario goes red, which is the proof that it is measuring
the right layer.

## Two shapes of 400, and the difference is the contract

```
{"bodySource":""}      → 400 REQUEST_VALIDATION  details.fields.bodySource = "Must be at least 1 character(s)."
{"bodySource":"   "}   → 400 BAD_REQUEST         "A reply body is required."   (no details.fields)
```

The first is AJV refusing the schema's `minLength`. The second is `replyToUgc` trimming and finding
nothing, which is a `BadRequestError` and therefore carries no field map. A client that renders
field errors from `details.fields` shows nothing for the whitespace case, so the two are worth
pinning separately rather than asserting "a 400".

## The sanitizer covers this path too

The reply goes through `renderBody`, the same allow-list the public authoring path uses. With
`bodyFormat: "html"` and a payload carrying a script tag, a `javascript:` href and an `onerror`
attribute, what is persisted is:

```html
<p>hi</p>
<a rel="nofollow noopener noreferrer" target="_blank">x</a>
```

The script element and its contents are discarded, the `javascript:` scheme is not in
`allowedSchemes` so the whole `href` goes, and the image is not in `allowedTags`. Worth asserting
on this route specifically: an administrator is a trusted author on most surfaces, and "trusted"
is how a sanitizer gets skipped. This one is not skipped. It is also the fourth surface in this
lane where the same rule is written independently — #939 filed the fifth, where it was written
without the scheme check at all.

## Two things this endpoint does not do

**No idempotency.** Two identical `POST`s make two replies with distinct ids and both appear in the
thread. A moderator double-clicking answers a customer twice. That is a UI concern rather than a
contract defect — there is no natural key here and inventing one would refuse a moderator's genuine
second thought — but it is written down so the absence reads as a decision.

**No depth check.** `replyToUgc` never calls `depthOf`, so a reply past the type's `ugc.maxDepth`
is accepted with `201`, stored `APPROVED`, and silently dropped by `nestThread` when the storefront
renders the thread. The public authoring path refuses the identical move with `400
ugc.reply_too_deep`. That is #960, along with its second half: the "an official reply landed"
notification goes to the parent post's author, which for a reply to a reply is the moderator
themselves.

Replying to a REJECTED post is allowed and answers `201`. The reply is invisible publicly because
its root is not listed, so nothing leaks; it is how a moderator annotates a rejected thread.

## Scenarios

| #   | Given / When                                                                               | Then                                                                                              | Class        |
| --- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- | ------------ |
| 1   | A plain-text reply to an approved comment                                                  | 201; `isOfficial: true`, `status: "APPROVED"`, `parentId` and `rootId` set to the parent's thread | `happy`      |
| 2   | A markdown reply                                                                           | 201; `bodyFormat: "markdown"` and `bodyHtml` compiled and sanitized                               | `happy`      |
| 3   | Read the public thread back                                                                | the reply is nested under its parent with `isOfficial: true` and `authorName: null`               | `round-trip` |
| 4   | 🔴 The same public body                                                                    | contains neither the replying admin's user id nor their email address                             | `pii`        |
| 5   | `{"bodySource":""}`                                                                        | 400 `REQUEST_VALIDATION` with `details.fields.bodySource`                                         | `validation` |
| 6   | `{"bodySource":"   "}`                                                                     | 400 `BAD_REQUEST` "A reply body is required.", **without** `details.fields`                       | `validation` |
| 7   | 🔴 `bodyFormat: "html"` with a script tag, a `javascript:` href and an `onerror` attribute | 201; the persisted `bodyHtml` carries none of the three                                           | `validation` |
| 8   | An id no post has, and a soft-deleted post                                                 | 404 both times                                                                                    | `notfound`   |
| 9   | No cookie, then a garbage token                                                            | 401 both times                                                                                    | `unauth`     |
| 10  | An admin holding `content:manage` only                                                     | 403 `FORBIDDEN`                                                                                   | `forbidden`  |
| 11  | The same reply posted twice                                                                | 201 twice, two rows, two ids — no idempotency, by decision                                        | `conflict`   |
| 12  | A reply to a REJECTED post                                                                 | 201; invisible on the public read because its root is not listed                                  | `happy`      |
| 13  | 🔴 A reply to a reply on a type configured `maxDepth: 2`                                   | **should** 400 `ugc.reply_too_deep`; today 201 and never rendered — `skip`, #960                  | `validation` |
| 14  | 🔴 A moderator acting in A replies to one of B's posts                                     | **should** 404; today 201, published in B's staff voice — `skip`, #957                            | `ownership`  |

**Not applicable.** `list` — a single write. `locale` — the reply body is the moderator's own text
and is not translated; the error locale is pinned on the detail read. `ratelimit`, `feature-gate` —
the latter is pinned once, on the queue.
