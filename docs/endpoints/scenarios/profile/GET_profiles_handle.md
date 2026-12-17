---
id: GET /profiles/{handle}
auth: public
feature: "—"
test: test/endpoint/account/public-profile.test.ts
dependsOn:
  - PUT /me/profile/public
settings: []
i18n: n/a
notes: "🔴 Two layers keep a row's other columns off an anonymous route: the DTO literal, and — since #922 — the schema."
---

# GET /profiles/{handle} — scenarios

- **Auth:** public
- **Depends on:** `PUT /me/profile/public`
- **Test:** `test/endpoint/account/public-profile.test.ts`

## 🔴 Two layers stand between the row and an anonymous caller (issue AC 1)

When this bundle was written the response schema was `{ 200: { type: "object",
additionalProperties: true } }` — the shape the `scenario-document` skill calls out for
`GET /config/` — and **Fastify removed nothing on the way out.** AC 1 was held up by exactly one
thing: the explicit DTO literal in `getPublicProfile`, which builds `{ handle, displayName, bio,
avatarUrl, posts }` field by field from the row rather than spreading it, and was one `...profile`
away from shipping the moderation note, the internal user id and every column the row grows later.

#922 closed that root: the 200 now declares its properties, so the serialiser filters too, and since
#1096 every nested node in the document either declares its members or states why it cannot. The DTO
literal is still the first layer, and the tests below are written so that either layer failing alone
is caught.

Two consequences for how the tests are written:

- The leak assertion is over the **whole serialised body**, not key by key. A key-by-key check
  passes the day somebody adds the email under a different name, which is precisely the failure the
  missing schema makes possible.
- There is a second assertion on the **exact key set** of the top-level object and of each post.
  Growing the DTO is then a decision that turns a test red, instead of a diff nobody reads.

`expectNoPii` runs too, but it cannot be the whole answer: its list is credential material
(`passwordHash`, `twoFactorSecret`, tokens), and none of AC 1's fields — email, phone, address,
order history — is on it. An email address is not a credential and would sail through.

## Hidden and unknown must be the same answer (AC 3)

`findPublicProfileByHandle` filters on `profileStatus: "APPROVED"` **and** `isPublic: true` in the
query, so a hidden or unmoderated profile never reaches the DTO at all — the endpoint 404s from the
repository, not from a check the handler could forget.

The scenario that matters is not that it 404s but that it 404s **identically** to an unknown handle,
body included. A profile set private is hiding the fact that it exists; a distinguishable 404 would
be a directory of exactly the handles that are taken but hidden, which is the one thing the setting
is for. S7 compares the two responses byte for byte rather than comparing status codes.

## A deactivated or erased account has no page — F-067

The profile row outlives the account's sign-in, and `APPROVED` and `isPublic` say nothing about whether
the account behind it is still active. A deactivated account, or one that has been erased, now answers
404 on its handle, exactly as an unknown handle does, so the page cannot be read for a person who is
gone. Asserted by S6b in `test/endpoint/account/public-profile.test.ts` ("S6b 404 🔒 — a deactivated
account's page, and a deleted one's, go with the account (F-067)").

## Only approved posts, and the post is not a row

`listApprovedByUser` filters by status, so a pending or rejected review does not appear on its
author's own public page. The per-post projection is checked against its exact key set for the same
reason as the profile's: `userId`, `status` and the moderation columns all live on `UgcPost`, and a
spread would carry them.

The end-to-end walk of the moderation lifecycle — pending profile becomes visible when approved,
a pending post stays invisible — is `test/integration/ugc-profiles.test.ts`. It is referenced here
rather than duplicated: two tests of one rule disagree the day the rule changes.

| #   | Given / When                                                                                                      | Then                                                                               | Class      |
| --- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ---------- |
| S1  | an approved, public profile                                                                                       | 200; the exact key set `handle`, `displayName`, `bio`, `avatarUrl`, `posts`        | happy      |
| S2  | 🔴 that profile's owner has a phone, an address and a moderation note                                             | none of them, nor the user id nor the profile row id, appears anywhere in the body | pii        |
| S3  | a **different** input: a profile with no display name and no bio                                                  | 200; nulls, not omissions, and an empty post list                                  | happy      |
| S4  | an unknown handle                                                                                                 | 404 in the standard envelope                                                       | notfound   |
| S5  | 🔴 the owner has set `isPublic: false`                                                                            | 404 — the public route does not serve a hidden profile                             | notfound   |
| S6  | 🔴 a `PENDING` profile, and a `REJECTED` one                                                                      | 404 for both — moderation state gates the public read                              | notfound   |
| S6b | 🔴 an approved, public profile whose account is then deactivated, and another whose account is erased (**F-067**) | 404 for both, like an unknown handle                                               | notfound   |
| S7  | 🔴 hidden vs never-existed                                                                                        | identical status **and identical body** — no oracle for which handles are taken    | pii        |
| S8  | the handle typed as `CaseCheck` and as `CASECHECK`                                                                | 200 both times — the read matches what the write lower-cased                       | happy      |
| S9  | three approved posts, `?page=1&pageSize=2`, then `?page=99`                                                       | 2 posts, then an empty list — past the end is empty, not an error                  | list       |
| S10 | `?pageSize=1000`                                                                                                  | 400 `REQUEST_VALIDATION` with `details.fields`                                     | validation |
| S11 | 🔴 one approved post by a member                                                                                  | the post's exact key set — no `userId`, no `status`, no moderation columns         | pii        |

**Not applicable:** `unauth` and `forbidden` (the endpoint is public by design — that is what makes
the `pii` rows the sharp ones), `round-trip` (read-only), `conflict`, `ownership` (there is no
caller identity to scope by), `feature-gate`, `locale` (a member's own free text, stored in one
language and served as written), `ratelimit` (app default only).
