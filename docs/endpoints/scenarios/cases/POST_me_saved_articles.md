---
id: POST /me/saved-articles
auth: user
feature: "—"
test: test/endpoint/dashboard/me-dashboard.test.ts
dependsOn:
  - POST /auth/otp/verify
settings: []
i18n: n/a
notes: "🔴 The upsert's update is deliberately EMPTY — re-saving must not reorder somebody's list."
---

# POST /me/saved-articles — scenarios

- **Auth:** user
- **Depends on:** `POST /auth/otp/verify`
- **Test:** `test/endpoint/dashboard/me-dashboard.test.ts`

## 🔴 There is no serialisation net on this whole surface

Every one of the seven responses in `me-dashboard.routes.ts` declares
`{ type: "object", additionalProperties: true }`. Fastify strips **nothing** on any of them, so the
explicit maps in `me-dashboard.service.ts` are the only thing shaping these payloads — which is why
every scoping assertion in this bundle is written over the **whole serialised body**.

## 🔴 AC 2, first half: saving twice, and why the timestamp matters

`saveArticle` is an upsert whose `update` is `{}`. That empty object is the decision: a re-save
that touched `createdAt` would move the article to the top of somebody's "recently saved" list for
an action they did not take — a bookmark button pressed twice would silently reorder their library.

So the scenario asserts two things after the second save: still one row, **and the same
`createdAt`**. A row count alone passes for an upsert that overwrites the timestamp.

## Only a published article

`saveArticleForUser` refuses an entry that is missing, soft-deleted or not `PUBLISHED`, with a 400.
A save is a promise that the thing can be opened again later; a draft is not that, and an unchecked
save would let a client keep a handle on an entry the instance has not published.

## The uniqueness includes the person

`(userId, targetType, targetId, type)`. An index that forgot the user would make a popular article
savable by exactly one person, which is the sort of thing nothing notices until an instance has
users. S7 has two accounts save the same entry and asserts two rows.

## 🔒 A members-only or role-restricted entry cannot be saved (F-055)

Saving answers **400** for an entry the person could not read, as it does for an unpublished one:
otherwise a save would be a way to learn that a gated slug exists, and the list would carry a row the
person cannot open. Proved in `test/endpoint/dashboard/me-dashboard.test.ts` (S4b).

| #   | Given / When                                                                   | Then                                                        | Class      |
| --- | ------------------------------------------------------------------------------ | ----------------------------------------------------------- | ---------- |
| S1  | a published article                                                            | 204; the relation exists as `favourite` on `entry`          | round-trip |
| S2  | 🔴 the same article again (AC 2)                                               | 204; still one row, **and `createdAt` has not moved**       | round-trip |
| S3  | 🔴 a DRAFT entry                                                               | 400; nothing written                                        | validation |
| S4  | a **different** input: an unknown id, then a deleted one                       | 400 both                                                    | validation |
| S5  | an empty body, then one with an unknown property                               | 400 naming `entryId`, then 400                              | validation |
| S6  | no credentials, whatever the body                                              | 401                                                         | unauth     |
| S7  | 🔴 two accounts save the same article                                          | 204 both; **two** rows — the uniqueness includes the person | conflict   |
| S8  | 🔒 a members-only entry for a non-member, then a role-restricted entry (F-055) | 400, and no relation row is written                         | validation |

**Not applicable:** `forbidden`, `notfound` (an unsavable entry is a 400 with a reason, not a 404 —
the caller named something that exists in their world), `ownership` (nothing is addressed that could
belong to somebody else; the DELETE carries that class), `feature-gate`, `locale`, `list`,
`pii` (204 has no body), `ratelimit` (app default).
