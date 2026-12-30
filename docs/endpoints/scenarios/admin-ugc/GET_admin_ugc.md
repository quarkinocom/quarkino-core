---
id: GET /admin/ugc/
auth: admin
feature: "—"
test: test/endpoint/admin/ugc-moderation.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "The one endpoint on this surface that narrows by organisation. Every by-id sibling does not (#957), which is why the passing scenario here is written as the contrast rather than as reassurance."
---

# GET /admin/ugc/ — scenarios

**Labels (F-230).** `?label=<key>` keeps only the records carrying that label, inside what the operator could already see; a label that does not exist matches nothing, and one kept for other operators narrows as any other does (#356).

- **Auth:** admin · **Permission:** `ugc.list` · **Feature:** none
- **Test:** `test/endpoint/admin/ugc-moderation.test.ts`

## The queue is the only narrowed read on this surface

`listUgcForAdmin` takes a `ModerationFilter` carrying `organizationId`, and `listForModeration`
applies `whereForOrg("own_org", …)` to both the rows and the count. That is correct, and it is
also the whole of the tenant isolation on `/admin/ugc`: the detail read, the three writes and the
profile half apply no organisation predicate at all (#957).

So the cross-organisation scenario here **passes**, and it is written down precisely because it
passes. A reader who finds only failing cross-tenant scenarios on the sibling endpoints would
reasonably conclude the surface has no scoping at all; the truth is worse and more specific — it
has scoping in the one place that does not need it, because the ids the writes take are handed out
by the public storefront read.

## No sort, and no list contract

`sort=-createdAt` is a `400 REQUEST_VALIDATION` naming `sort` as an unknown field. This list is not
declared with `defineListContract`: the querystring is hand-written on the route, so none of
`sort`, `ids`, `notIds`, `createdFrom` or `createdBy` exist here, and the order is fixed at
`createdAt desc`. That is a gap against `docs/list-contract.md` rather than a defect — a moderation
queue that is always newest-first is defensible — but it is worth knowing that the vocabulary a
client would expect from every other admin list is absent from this one.

The response envelope is `{ total, items }`. It does not echo `page` or `pageSize`, which the
public UGC reads beside it do (`{ items, total, page, pageSize }`).

## Nothing is stripped on the way out

Every response on this surface is declared `{ type: "object", additionalProperties: true }`, so
`fast-json-stringify` removes nothing. There is no serialisation net under the mapper. That is why
the leak assertion is written over the **whole serialised body** rather than key by key: on a
surface with a declared schema, a key-by-key check tests the schema; here there is no schema to
test, and the mapper is the only guard there is.

`authorEmail` is present, deliberately. A moderator deciding on a guest comment needs the address
the guest gave. The `pii` class here is about the credential set — `passwordHash`,
`twoFactorSecret`, `recoveryCodes`, raw tokens — none of which appears.

## Switching the public feature off does not close the queue

With the `comments` feature disabled, `GET /content/{type}/{slug}/comments` answers `404` and
`GET /admin/ugc` still answers `200`. Moderation of the existing backlog also still works. Read as
a decision this is right — an operator who turns a surface off still has a queue to clear and
reports to answer — but nothing in the code says it was a decision, so the scenario pins it.

Each item of the summary carries `authorPrivate`, true when its author made the post private; a moderator cannot make such a post public (F-074, `PATCH /admin/ugc/{id}/private`).

## Scenarios

| #   | Given / When                                                  | Then                                                                                        | Class          |
| --- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | -------------- |
| 1   | A moderator lists the queue with posts in several statuses    | 200; every post is present, newest first, with `entryTitle` resolved                        | `happy`        |
| 2   | The same moderator asks for `?status=PENDING`                 | 200; only the pending posts, and `total` counts the same predicate                          | `happy`        |
| 3   | `?page=0`                                                     | 400 `REQUEST_VALIDATION`, `details.fields.page` = "Must be at least 1."                     | `validation`   |
| 4   | `?pageSize=101`                                               | 400 `REQUEST_VALIDATION` naming `pageSize`; never a silent clamp                            | `validation`   |
| 5   | `?status=NOPE`                                                | 400 `REQUEST_VALIDATION` enumerating the four statuses                                      | `validation`   |
| 6   | `?nope=1`                                                     | 400 `REQUEST_VALIDATION`, `details.fields.nope` = "Unknown field."                          | `validation`   |
| 7   | No cookie, then a garbage token                               | 401 both times, standard envelope                                                           | `unauth`       |
| 8   | An admin holding `content:manage` and not `ugc:manage`        | 403 `FORBIDDEN`                                                                             | `forbidden`    |
| 9   | `?kind=REVIEW`, `?entryId=`, `?userId=`, `?reportedOnly=true` | each returns only its matching rows, and `total` agrees                                     | `list`         |
| 10  | `?entryId=` an id that exists nowhere                         | 200 `{ total: 0, items: [] }` — an empty set, not a 404                                     | `list`         |
| 11  | `?sort=-createdAt`                                            | 400 `REQUEST_VALIDATION` — this list has no sort vocabulary                                 | `list`         |
| 12  | A post carrying a user, listed                                | the serialised body contains no `passwordHash`, `twoFactorSecret`, `recoveryCodes` or token | `pii`          |
| 13  | A moderator in organisation A lists while B has posts         | 200; B's posts are absent from `items` **and** from `total`                                 | `ownership`    |
| 14  | The `comments` feature is disabled, then the queue is listed  | 200; the public comments read on the same entry answers 404                                 | `feature-gate` |
| 15  | Any successful list                                           | `cache-control: private, no-store`                                                          | `happy`        |

**Not applicable.** `notfound` — the endpoint takes no id, and an unmatched filter is an empty page.
`round-trip` — it writes nothing. `conflict` — no unique key, nothing to duplicate. `locale` — the
payload carries no translated text; the error envelope's locale is exercised on
`GET /admin/ugc/{id}`, where a 404 message actually differs. `ratelimit` — no `config.rateLimit` on
any route in this file; only the global limiter applies, and a test of it would measure the plugin.
