---
id: GET /admin/ugc/profiles
auth: admin
feature: "—"
test: test/endpoint/admin/ugc-moderation.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "#957 — a public profile is one identity across every organisation's storefront, so only the instance's own moderators (acting in root, or holding :all_orgs) may open this queue; a tenant moderator gets 403."
---

# GET /admin/ugc/profiles — scenarios

- **Auth:** admin · **Permission:** `ugc.list` · **Feature:** none
- **Test:** `test/endpoint/admin/ugc-moderation.test.ts`

## The profile queue is the instance's, not a tenant's (#957)

`listUgcForAdmin` takes an `organizationId` and applies it. `listProfilesForAdmin`, in the same
file, takes `{ status, page, pageSize }` and nothing else, and `listProfilesForModeration` builds
no organisation predicate. So every tenant's moderation queue lists every other tenant's members'
public profiles, and any of them can approve or reject one.

Unlike the post half of #957 this was not simply a missing predicate. A `PublicProfile` hangs off a
`User`, not off an organisation, and a user may be a member of several — so "which tenant moderates
this handle" had no answer in the data model. The handle namespace is instance-wide too: `janedoe` is
unique across the installation, not per tenant. The answer was "everyone", arrived at by omission.

**Decided (#957): the instance moderates a profile, a tenant does not.** A profile's handle, bio and
avatar show on every organisation's storefront at once, so one tenant rejecting it takes a person's
identity off every other tenant's pages. Only an operator acting in root — the instance's own team —
or one holding the permission with `:all_orgs` may list or moderate profiles; a tenant moderator gets
**403** `ugc.profiles_are_moderated_by_the_instance` and keeps what is theirs, the posts on their
organisation's content. A 403 rather than a 404 or an empty list: profiles are public by handle, so
nothing here is a secret record, and an empty queue would read as "nothing to review". This is how
platforms with one identity across many communities divide the work — the community moderates what is
said in it, the platform moderates who the person is. Per-tenant profile state was the alternative and
was not taken: a new model, a migration, and every storefront read re-pointed, to answer a question
nobody has asked for.

## What a profile summary carries

`userId`, `handle`, `displayName`, `bio`, `avatarAssetId`, `isPublic`, `profileStatus`,
`createdAt`. No email — which matters, because `moderateProfile` looks the owner's email up to
notify them and could easily have carried it into the payload. The `pii` assertion covers the whole
serialised body, since the response is `additionalProperties: true` and nothing is stripped.

`userId` is an internal id and is present deliberately: it is the path parameter of the moderation
write beside it, so the queue would be unusable without it.

## The public feature being off does not close this queue

With `public_profiles` disabled, `GET /profiles/{handle}` answers `404` — the whole route group is
registered inside `featureGated("public_profiles", …)`, which hooks the wrapping scope, so the
refusal lands ahead of auth and a guest sees 404 rather than 401. `GET /admin/ugc/profiles` still
answers `200`. Same reading as the comment queue: a backlog outlives the switch that hid it.

## Scenarios

| #   | Given / When                                                | Then                                                                                     | Class          |
| --- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------- | -------------- |
| 1   | Profiles exist in several statuses; the queue is listed     | 200; all of them, with `total`                                                           | `happy`        |
| 2   | `?status=PENDING`                                           | 200; only pending profiles, and `total` counts the same predicate                        | `happy`        |
| 3   | `?page=0`, `?pageSize=101`, `?status=NOPE`, `?nope=1`       | 400 `REQUEST_VALIDATION` each, naming the offending field                                | `validation`   |
| 4   | No cookie, then a garbage token                             | 401 both times                                                                           | `unauth`       |
| 5   | An admin holding `content:manage` only                      | 403 `FORBIDDEN`                                                                          | `forbidden`    |
| 6   | A page past the end                                         | 200 `{ total: n, items: [] }` — an empty page, not a 404                                 | `list`         |
| 7   | No profiles at all                                          | 200 `{ total: 0, items: [] }`                                                            | `list`         |
| 8   | Any listing                                                 | the serialised body carries no email address, `passwordHash`, `twoFactorSecret` or token | `pii`          |
| 9   | `public_profiles` is disabled, then the queue is listed     | 200, while `GET /profiles/{handle}` answers 404 to a guest                               | `feature-gate` |
| 10  | A tenant's moderator (acting in A, not root) lists profiles | 403 `FORBIDDEN`; an `:all_orgs` holder acting in A gets 200 with the whole queue (#957)  | `ownership`    |

**Not applicable.** `notfound` — no id. `round-trip` — a read. `conflict` — nothing unique is
written. `locale` — no translated text in the payload. `ratelimit` — no per-route limiter.
