---
id: GET /me/profile/public
auth: user
feature: "—"
test: test/endpoint/account/public-profile.test.ts
dependsOn:
  - PUT /me/profile/public
settings: []
i18n: n/a
notes: "The owner's view is the one that shows profileStatus — the public read never does."
---

# GET /me/profile/public — scenarios

- **Auth:** user
- **Depends on:** `PUT /me/profile/public`
- **Test:** `test/endpoint/account/public-profile.test.ts`

## The two reads of one row, and why they differ

This endpoint and `GET /profiles/{handle}` read the same `PublicProfile` row and must not return the
same thing. The owner needs `profileStatus` and `isPublic` — without them the page cannot say "your
profile is waiting for review", and a member whose profile is invisible has no way to find out why.
The public read must not carry either: `profileStatus` on a public page announces that a handle
exists in a state the moderators have opinions about.

`toOwnProfileDTO` is the explicit literal that draws the line, and its key set is asserted. The
moderation **note** is on neither side — it is the moderator's working text, and the owner reading
their own rejection reason is a product decision nobody has made.

AC 3 lives here as the second half of a pair: the same fixture that 404s on `/profiles/{handle}`
must still answer 200 here. Both halves are asserted in the same test so they cannot drift apart.

## Not opted in is `null`, not 404

A member who has never claimed a handle gets `200 { profile: null }`. That is right: the resource is
"my public profile", it always exists conceptually, and a 404 would make a client that renders an
opt-in form treat the normal case as an error.

| #   | Given / When                                  | Then                                                              | Class     |
| --- | --------------------------------------------- | ----------------------------------------------------------------- | --------- |
| S1  | a member who has never claimed a handle       | 200 `{ profile: null }` — not a 404                               | happy     |
| S2  | 🔴 the owner's profile with `isPublic: false` | the public route 404s; the owner still reads it, `isPublic` shown | happy     |
| S3  | 🔴 a **different** input: a `PENDING` profile | the public route 404s; the owner is told `profileStatus: PENDING` | happy     |
| S4  | no credentials                                | 401, whatever else is sent                                        | unauth    |
| S5  | 🔴 A reads while B has a profile              | A gets `{ profile: null }` — the route is scoped by the session   | ownership |
| S6  | a profile carrying a moderation note          | exact key set; the note appears nowhere                           | pii       |

**Not applicable:** `validation` (no body, no query), `forbidden` (any signed-in member may read
their own; there is no capability above it), `notfound` (see above — absence is `null`),
`round-trip` (read-only), `conflict`, `feature-gate`, `locale`, `ratelimit` (app default).
