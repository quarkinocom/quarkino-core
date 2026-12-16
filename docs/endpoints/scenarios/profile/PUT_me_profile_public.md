---
id: PUT /me/profile/public
auth: user
feature: "—"
test: test/endpoint/account/public-profile.test.ts
dependsOn:
  - POST /auth/otp/verify
settings: []
i18n: n/a
notes: "🔴 A refused handle must leave the caller's own profile exactly as it was (AC 2). ✅ #1092: the avatar must be an IMAGE the caller uploaded, or one that is not private — 422 naming `avatarAssetId`, with one message for every reason."
---

# PUT /me/profile/public — scenarios

- **Auth:** user
- **Depends on:** `POST /auth/otp/verify`
- **Test:** `test/endpoint/account/public-profile.test.ts`

## AC 2 is two claims, and the second is the one that can quietly fail

"Handle uniqueness is enforced, case-insensitively" is the easy half: the handle is lower-cased
before the `HANDLE_RE` test and the unique index does the rest, so `TakenHandle` and `takenhandle`
collide. The 409 comes from catching Prisma's `P2002`, which means it is the **database** that
decides, not a pre-flight `findFirst` — so two simultaneous claims cannot both win.

The half worth testing is "**and does not modify the caller's profile**". A conflict thrown from
inside an upsert is exactly the shape that leaves a partial write behind, and a test that stops at
`expect(409)` would never see it. Two rows in the table cover it: a caller with no profile must
still have none, and a caller with an existing profile must still have the old one, unchanged and
still `APPROVED`.

## Editing costs you your visibility, on purpose

Any write sets `profileStatus` back to `PENDING`, so an approved profile disappears from the public
directory until a moderator looks again. That is the intended trade — otherwise the moderation step
approves a bio that can be rewritten to anything a minute later. The round-trip scenario asserts
both halves: the row is `PENDING`, and `GET /profiles/{handle}` now 404s for a handle that answered
200 a moment earlier.

## The closed body is a privilege boundary, not tidiness

`additionalProperties: false` on the request body is what stops `{"handle":"x","profileStatus":
"APPROVED"}` reaching the service at all. It is asserted as its own scenario, with the row count
checked afterwards, because a 400 that still wrote something would satisfy a status-code assertion.

🔴 **Which layer is the real guard, measured.** Opening the schema to `additionalProperties: true`
turns this scenario red on its status code — but the profile it then creates is still `PENDING`.
`upsertProfile` builds its `shared` literal field by field, so `profileStatus` is not reachable
through the body whatever the schema says. **The explicit literal is the guard; the closed body is
defence in depth.** Recorded because the reverse belief is the expensive one: somebody relaxing the
schema for a new optional field would be told by this test that they had opened a hole, and
somebody rewriting `upsertProfile` to spread its input would be told nothing at all.

Reserved handles (`admin`, `support`, `official`, …) answer **409**, not 400. Both are defensible;
409 is the one that treats "somebody already has this" and "nobody may have this" as the same
question from the caller's side, which is the answer that does not leak the reserved list.

## ✅ The avatar is a permission question, and it was asked as an existence question (#1092)

The checks were `findAssetById` plus `kind === "IMAGE"`, and neither is a permission: **any** image
in the instance became anybody's avatar — a case document, an export, another member's upload.
Nothing was disclosed, because the `/media` proxy refuses to serve a private asset, so what was wrong
is the association the profile row records rather than a leak. It is still a row this system wrote
saying a person's face is somebody else's file.

**The rule (§6.3 option B): an asset the caller uploaded, or one that is not private.** `isPrivate`
is decided by the upload policy the bytes were accepted under, so "public" means a deliberate
configuration rather than a default nobody chose — and it is the same column the proxy already
refuses on, which keeps the profile row and what the proxy will serve in agreement.

Two rules it deliberately is **not**. Not the `asset-intent` rule (#910, #898), which asks "was this
uploaded FOR this reference" — right for a form field, wrong here, because an avatar is chosen from a
library the member browses rather than uploaded at the moment it is used. And not "own assets only",
which would break that ordinary case for the sake of a stricter-sounding sentence.
`test/endpoint/_meta/asset-reference-guard.test.ts` records the door as `guarded` **by a named rule**,
so "guarded" stays a claim about the door rather than about which key opens it.

🔒 **One message for every reason** — missing, wrong kind and not-yours answer identically, on
`asset-intent.ts`'s own precedent: a refusal that distinguishes them is an oracle for which asset ids
exist in the instance.

## 🔴 The GET and the PUT of this path answer in different shapes

`getMyPublicProfile` sends `{ profile }`; `putMyPublicProfile` sends the DTO bare. Both responses
declare `additionalProperties: true`, so neither shape is pinned by a schema and no generated client
would notice. The test asserts the current behaviour of each rather than the one they ought to
share: pinning it makes changing it a visible decision instead of a silent one. Not filed as a
defect — it is a wart in an endpoint pair with one caller, and unifying it is a breaking change that
should be made deliberately, not as a side effect of a QA pass.

| #    | Given / When                                                 | Then                                                                           | Class      |
| ---- | ------------------------------------------------------------ | ------------------------------------------------------------------------------ | ---------- |
| S1   | a first claim of `NewHandle`                                 | 200; the row reads back lower-cased and `PENDING`                              | round-trip |
| S2   | a **different** input: editing an approved profile's bio     | 200; the row is `PENDING` again **and** the public read now 404s               | round-trip |
| S3   | 🔴 `TakenHandle` where `takenhandle` belongs to someone else | 409; the caller still has **no** profile; the owner's row is untouched         | conflict   |
| S4   | 🔴 the same, by a caller who already has a profile           | 409; the caller's existing handle and `APPROVED` status survive intact         | conflict   |
| S5   | the reserved handle `admin`                                  | 409; nothing written                                                           | conflict   |
| S6   | `-nope-`, then `no spaces`                                   | 400 both — the pattern is checked after lower-casing, not instead of it        | validation |
| S7   | a body with no `handle`                                      | 400 `REQUEST_VALIDATION` with `details.fields` naming `handle`                 | validation |
| S8   | 🔴 `{ handle, profileStatus: "APPROVED" }`                   | 400 from the closed body; no row created — self-approval is not reachable      | validation |
| S9   | no credentials, empty body                                   | 401 and **no** `details.fields` — the guard runs in `onRequest`, before schema | unauth     |
| S10  | a successful write                                           | no credential material anywhere in the response                                | pii        |
| S11  | 🔒 another member's **private** image as `avatarAssetId`     | ✅ 422 naming `avatarAssetId`; no profile created — **#1092**                  | pii        |
| S11b | the caller's **own** private image; then any public image    | 200 both — a library an operator browses is the ordinary case                  | happy      |
| S11c | 🔒 missing, wrong-kind and not-yours ids in turn             | one status, one key, one message — the refusal is not an asset-id oracle       | pii        |

**Not applicable:** `forbidden` (every member may publish their own profile; there is no capability
above it), `notfound` (the route addresses the caller, never an id), `ownership` (covered by S3/S4,
which are the ownership case wearing a conflict's status code), `feature-gate`, `locale`,
`list`, `ratelimit` (app default).
