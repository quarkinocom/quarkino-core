---
id: GET /me/saved-articles
auth: user
feature: "—"
test: test/endpoint/dashboard/me-dashboard.test.ts
dependsOn:
  - POST /me/saved-articles
settings: []
i18n: n/a
notes: "A saved article whose entry has since gone drops out rather than rendering untitled."
---

# GET /me/saved-articles — scenarios

- **Auth:** user
- **Depends on:** `POST /me/saved-articles`
- **Test:** `test/endpoint/dashboard/me-dashboard.test.ts`

## 🔴 There is no serialisation net on this whole surface

Every one of the seven responses in `me-dashboard.routes.ts` declares
`{ type: "object", additionalProperties: true }`. Fastify strips **nothing** on any of them, so the
explicit maps in `me-dashboard.service.ts` are the only thing shaping these payloads — which is why
every scoping assertion in this bundle is written over the **whole serialised body**.

## A save is an edge, and the entry is resolved separately

Since M44 T44.3b a save is a `favourite` relation to a target of type `entry`, not a row in a
`saved_articles` table. The list therefore runs two queries — the relations, then the entries by
primary key — because the edge is polymorphic and there is no relation for Prisma to follow.

The consequence worth a scenario is what happens to an article that has since been deleted: it has
no entry to resolve, and it **drops out**. The alternative is a card with no title that nothing can
open, so the decision is right — and it is invisible from any test that never deletes an entry.

## 🔒 Only what the person may still read is listed (F-055)

A save is an edge, and the entry behind it can stop being readable after it was saved: unpublished,
restricted to roles the person lacks, gated on an entitlement they no longer hold, or outside its dates
(early access, a lapsed membership's grace, #265). Such an entry is
left out of the list, like a deleted one, and `total` counts the same rows, so the number on the badge
never disagrees with the page. It comes back when it is readable again. The dashboard's `savedCount`
counts the same set. Proved in `test/endpoint/dashboard/me-dashboard.test.ts` (S2b, S2c, S2d).

| #   | Given / When                                                                                | Then                                                                                                                      | Class     |
| --- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | --------- |
| S1  | one saved article                                                                           | 200; the exact row key set, with the entry's title and type                                                               | happy     |
| S2  | 🔴 the entry is soft-deleted afterwards                                                     | it drops out of the list, rather than rendering untitled                                                                  | happy     |
| S3  | a **different** input: nothing saved                                                        | 200 `{ articles: [] }`                                                                                                    | list      |
| S4  | 🔴 another account has saved something                                                      | none of it; the entry id appears nowhere in the body                                                                      | ownership |
| S5  | no credentials                                                                              | 401                                                                                                                       | unauth    |
| S6  | 🔒 a saved entry later unpublished, role-restricted or members-only for this person (F-055) | it drops out of the list and `total`; it returns when readable again                                                      | happy     |
| S7  | 🔴 the two newest saves are in early access (#265)                                          | neither listed nor counted, their titles nowhere; a page of 2 is full of the next two; both return when the window passes | happy     |
| S8  | 🔴 `?type=` with two types saved, one of the type unpublished since                         | only that type; `total` counts it alone, and only what the person may open                                                | list      |
| S9  | `?type=` with a key no type has                                                             | 200 with an empty list and `total` 0, as the search and the catalogue answer one                                          | list      |
| S10 | an entry with a featured image under a type's path pattern, and a plain one                 | `typeKey`, `path` as the sitemap states it, `image` by the rule a shelf uses                                              | happy     |
| S11 | one saved, then five                                                                        | the same number of statements                                                                                             | contract  |

S8 to S12 are in `test/endpoint/account/saved-articles-r2.test.ts`.

**Not applicable:** `forbidden`, `notfound`, `round-trip` (read-only), `conflict`, `feature-gate`,
`locale`, `ratelimit` (app default). The list is paged by `page` and `pageSize` (20, at most 100), and the
dashboard reads only its **count**.
