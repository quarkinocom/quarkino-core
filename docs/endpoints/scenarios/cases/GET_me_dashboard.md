---
id: GET /me/dashboard
auth: user
feature: "—"
test: test/endpoint/dashboard/me-dashboard.test.ts
dependsOn:
  - GET /me/notifications
  - GET /me/saved-articles
  - GET /me/profile-completion
settings: []
i18n: n/a
notes: "🔴 Six aggregates in one body with no schema — a scoping mistake in ONE would look like a correct dashboard."
---

# GET /me/dashboard — scenarios

- **Auth:** user
- **Depends on:** `GET /me/notifications`, `GET /me/saved-articles`, `GET /me/profile-completion`
- **Test:** `test/endpoint/dashboard/me-dashboard.test.ts`

## 🔴 There is no serialisation net on this whole surface

Every one of the seven responses in `me-dashboard.routes.ts` declares
`{ type: "object", additionalProperties: true }`. Fastify strips **nothing** on any of them, so the
explicit maps in `me-dashboard.service.ts` are the only thing shaping these payloads — which is why
every scoping assertion in this bundle is written over the **whole serialised body**.

## 🔴 AC 3 — six aggregates, and any one of them could be the one that leaks

`getMeDashboard` runs six queries in parallel: the caller's cases, their notification feed, their
saved count, their completion, plus two instance-wide content reads. Five of the six are scoped by
`userId` and each is scoped **separately**.

That is what makes the criterion sharp. A scoping mistake in exactly one of them produces a
dashboard that is correct in every visible way — the right name, the right case, the right
completion — with one number or one row belonging to somebody else. A test that checked the shape,
or even checked each aggregate's value, could pass while `recentNotifications` carried a
stranger's.

So the assertion is over the **whole serialised body**, against values only the second account has:
their notification's title and id, their saved article's id, their account id and their address.
With no response schema on this route, a leak arrives intact.

## The count is not the length of the list

`recentNotifications` is five rows; `unreadNotifications` is the count over the whole feed. S4
seeds eight and asserts the list is five and the count is eight — a "simplification" that derived
the badge from the returned rows would tell a member with two hundred notices that they have five.

## `latestCase` is null, not absent

An account with no case gets `latestCase: null`. A client destructuring the response needs the key
to exist, and "no case yet" is the normal state of a new member rather than an error.

## 🔒 Announcements and FAQ come through the public list read (F-053, F-055)

`announcements` and `faq` used to be every published entry of the type, in any organisation and any
language, with all of `data`. They now come through the same read the public list uses: the
instance's own (root) organisation only, because `/me` consults no storefront; only entries in the
request's language, with no fallback; only entries this person may see; and `data` is the public
field view, so a field naming a `readPermission` is withheld. `savedCount` counts only saved entries
the person may still read (F-055), the same set `GET /me/saved-articles` lists. `savedCountByType` counts them by content type key, each the
`total` of `?type=` for it, and leaves out a type with none (`test/endpoint/account/saved-articles-r2.test.ts`, S9). Proved in
`test/endpoint/dashboard/me-dashboard.test.ts` (S7, S2b, S2c).

| #   | Given / When                                                                                                              | Then                                                                                                               | Class     |
| --- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | --------- |
| S1  | one saved article and one notification                                                                                    | 200; the exact nine-key set; the counts agree; `latestCase: null`                                                  | happy     |
| S2  | 🔴 a second account with its own data (AC 3)                                                                              | every count zero, and **none** of their five identifying values in the body                                        | ownership |
| S3  | a **different** input: an account with a case                                                                             | `caseCount: 1` and `latestCase` naming it                                                                          | happy     |
| S4  | eight notifications                                                                                                       | five rows, and the count says **eight**                                                                            | list      |
| S5  | no credentials, then a garbage bearer token                                                                               | 401 both                                                                                                           | unauth    |
| S6  | any read                                                                                                                  | `cache-control: private, no-store`                                                                                 | happy     |
| S7  | 🔒 announcements in another organisation, in another language, role-restricted, and with a `readPermission` field (F-053) | only the root organisation's, request-language, readable entries; the permission-bound field is absent from `data` | ownership |
| S8  | 🔒 a saved entry that stops being readable (F-055)                                                                        | `savedCount` drops with it and agrees with the saved-articles list                                                 | happy     |

**Not applicable:** `validation` (no body, no query), `forbidden`, `notfound`, `round-trip`
(read-only — the writes it reflects are asserted on the endpoints that make them), `conflict`,
`feature-gate` (the announcement and FAQ content types are read if they exist and yield an empty
list if they do not, which is a content decision rather than a flag), `locale`, `ratelimit` (app
default; it is the page's one call, so metering it would meter the page).
