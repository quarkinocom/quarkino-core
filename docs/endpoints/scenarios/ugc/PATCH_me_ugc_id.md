---
id: PATCH /me/ugc/{id}
auth: user
feature: "—"
test: test/endpoint/ugc/me-ugc.test.ts
dependsOn:
  - GET /me/ugc/
settings: []
i18n: refusals are message keys
notes: "The refusal reads the masked status, not the stored one (#901): a SPAM post takes the edit the pending post it claims to be would."
---

# PATCH /me/ugc/{id} — scenarios

- **Auth:** user; a post belonging to somebody else reads as **404**, never 403
- **Test:** `test/endpoint/ugc/me-ugc.test.ts`

## AC 3 — the documented rule is refuse, not re-queue

An edit is allowed only while the post is `PENDING` **and** within `editWindowMinutes` of creation.
Anything else is a 409. So an approved post is never silently republished with new text, which is the
failure the criterion is about: a moderator approves what they read, and if the author can then
rewrite it, moderation approved nothing.

Both halves are asserted separately, because either alone would pass a test that only checked "an
approved post cannot be edited": a post inside its window but already approved, and a post still
pending whose window has closed. The second is seeded by writing `createdAt` into the past rather
than by waiting.

`editWindowMinutes: 0` is its own scenario, because the guard is `windowMs <= 0 || elapsed > windowMs`
— a configuration of zero means "never editable", not "editable forever", and the `<= 0` is the only
thing that makes it so.

## The 409 used to tell a spammer what the 200 refused to

A post caught by the spam screen is stored `SPAM` and reported to its author as a clean post on that
surface would be — the anti-oracle `maskStatusForAuthor` exists for. `editOwnPost` used to read the
**stored** status, so the author of a masked post was told it was pending and then refused an edit
with `ugc.this_post_can_no_longer_be`: post, try to edit, learn whether you were caught.

[#901](../../../../issues/901) made the refusal read the masked status, with the type's configuration
loaded first so that `auto` and `manual` answer alike. S11 was written `skip`ped against the defect
and stayed skipped after the fix; it runs now (#1104), and the edit response is masked by the same
required configuration as the list.

## Scenarios

| #   | Given / When                                                         | Then                                                                               | Class      |
| --- | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ---------- |
| S1  | A pending post inside its window, edited                             | 200; the body is re-rendered and the status stays `PENDING`                        | happy      |
| S2  | A **different input**: the title is replaced, then cleared with `""` | 200 both times; the row's title follows, and `null` after the clear                | happy      |
| S3  | 🔴 The row after S1                                                  | `bodySource` verbatim, `bodyHtml` re-sanitised, `editedAt` set, `status` untouched | round-trip |
| S4  | 🔴 An **approved** post, inside its window (AC3)                     | 409; the row's body, html and status are byte-for-byte what they were              | conflict   |
| S5  | 🔴 A pending post created before the window closed                   | 409, with a different message from S4                                              | conflict   |
| S6  | `editWindowMinutes: 0` on a pending post created a second ago        | 409 — zero means never, not always                                                 | conflict   |
| S7  | 🔴 Another account's post id (AC4)                                   | 404, not 403 — and the other account's row and status are unchanged                | ownership  |
| S8  | `bodySource: ""`, then `"   "`                                       | 400 from the schema, then 422 from the service — two different mechanisms          | validation |
| S9  | No credentials, then a garbage token                                 | 401                                                                                | unauth     |
| S10 | An id that belongs to nothing                                        | 404 in the standard envelope                                                       | notfound   |
| S11 | 🔴 A SPAM post, masked as pending, edited                            | 200, as a pending post is (#901; un-skipped by #1104)                              | conflict   |
| S12 | The 200 body over the whole serialised response                      | no ip, no user agent, no moderation note                                           | pii        |

**Not applicable:** `forbidden` — ownership is the whole authorisation question and it answers 404.
`list`, `locale`, `feature-gate`, `ratelimit` — none applies to this route.
