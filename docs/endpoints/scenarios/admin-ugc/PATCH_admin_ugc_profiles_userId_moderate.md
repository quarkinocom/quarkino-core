---
id: PATCH /admin/ugc/profiles/{userId}/moderate
auth: admin
feature: "—"
test: test/endpoint/admin/ugc-moderation.test.ts
dependsOn:
  - GET /admin/ugc/profiles
settings: []
i18n: n/a
notes: "AC3's premise is stale — there is no 'private' profile status. The enum is APPROVED | REJECTED | SPAM, and the AC is satisfied by REJECTED. Two independent gates stand between a profile and the public read, and only one of them is this endpoint's."
---

# PATCH /admin/ugc/profiles/{userId}/moderate — scenarios

- **Auth:** admin · **Permission:** `ugc.edit` · **Feature:** none
- **Depends on:** `GET /admin/ugc/profiles`
- **Test:** `test/endpoint/admin/ugc-moderation.test.ts`

## AC3 says "private" and the endpoint has no such thing

The bundle's third acceptance criterion reads _"Moderating a profile to private 404s
`GET /profiles/{handle}` while leaving the owner's own read working."_ There is no private profile
status. The body schema enumerates `APPROVED | REJECTED | SPAM`, and privacy is the **owner's**
control — `isPublic` on `PUT /me/profile/public` — not a moderator's.

The criterion is generated from the milestone breakdown, and this is the third stale premise this
lane has found in one; the correction is written here rather than worked around, as the scenario
skill asks. What the endpoint does have is the behaviour AC3 was reaching for, and the scenarios
assert that: rejecting a profile 404s the public read and leaves `GET /me/profile/public` answering
200 with the owner's own copy, `profileStatus: "REJECTED"` and all.

## Two gates, and the moderator holds one of them

A profile reaches `GET /profiles/{handle}` only when it is **approved** and the owner has set
`isPublic`. They are independent, and the pair is worth a scenario each way round, because an
approval that made a profile public regardless of the owner's switch would be a moderator
overriding a privacy choice. It does not: a profile the owner created with `isPublic: false` still
answers 404 after approval.

## The owner keeps their own copy

`GET /me/profile/public` answers `200` at every status, wrapped as `{ profile: … }` — note the
wrapper, which the `PUT` on the same path does not use, returning the bare object instead. The
owner can always see what they submitted and what happened to it, which is what makes a rejection
actionable rather than a disappearance.

## AC4 on this half

```json
{
  "action": "ugc.profile_moderated",
  "actorId": "<the moderator>",
  "targetType": "public_profile",
  "targetId": "<the owner's user id>",
  "metadata": { "to": "APPROVED" }
}
```

Actor, item, decision. `metadata` carries only `to` — there is no `from`, unlike the post decision
beside it, so the audit does not record what the profile's status was before. Minor, and not filed:
the previous status is recoverable from the preceding audit row, and the first row's absence of a
`from` is unambiguous.

## Scenarios

| #   | Given / When                                                               | Then                                                                                            | Class        |
| --- | -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------ |
| 1   | A PENDING profile is approved                                              | 200; `profileStatus: "APPROVED"`, and `GET /profiles/{handle}` now answers 200                  | `happy`      |
| 2   | The same profile is rejected                                               | 200; `GET /profiles/{handle}` answers 404                                                       | `happy`      |
| 3   | AC3 — after the rejection, the owner reads their own profile               | 200, `{ profile: { …, profileStatus: "REJECTED" } }`                                            | `ownership`  |
| 4   | Either write, read back                                                    | the persisted status, and an `ugc.profile_moderated` audit naming the actor and the owner       | `round-trip` |
| 5   | A profile whose owner set `isPublic: false` is approved                    | 200; the public read still answers 404 — approval is not an override                            | `ownership`  |
| 6   | The approved profile's public payload                                      | `handle`, `displayName`, `bio`, `avatarUrl`, `posts` — no user id and no email                  | `pii`        |
| 7   | `{"status":"PENDING"}`                                                     | 400 `REQUEST_VALIDATION` enumerating APPROVED, REJECTED, SPAM                                   | `validation` |
| 8   | Body omits `status`, or carries an unknown field                           | 400 `REQUEST_VALIDATION` naming it                                                              | `validation` |
| 9   | A user id with no public profile                                           | 404 `NOT_FOUND` "Profile not found."                                                            | `notfound`   |
| 10  | No cookie, then a garbage token                                            | 401 both times                                                                                  | `unauth`     |
| 11  | An admin holding `content:manage` only                                     | 403 `FORBIDDEN`                                                                                 | `forbidden`  |
| 12  | A profile already REJECTED is rejected again                               | 200 — a repeated decision is accepted, as on the post half                                      | `conflict`   |
| 13  | A tenant's moderator (acting in A, not root) approves or rejects a profile | 403 both ways; the profile stays PENDING, private, unaudited; root's approval then lands (#957) | `ownership`  |

**Not applicable.** `list` — a single write. `locale` — the payload carries no translated text.
`ratelimit` — no per-route limiter. `feature-gate` — pinned on the profile queue.
