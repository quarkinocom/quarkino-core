---
id: GET /admin/links/redirects/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/redirects.test.ts
dependsOn:
  - POST /admin/links/redirects
settings: []
i18n: n/a
notes: "🔴 Had no test of its own at all before this bundle — the only endpoint in the pair with no coverage under any name."
---

# GET /admin/links/redirects/{id} — scenarios

- **Auth:** admin · **Permission:** `links.view` (expanded from `content:manage`)
- **Test:** `test/endpoint/admin/redirects.test.ts`

## 🔴 This endpoint had no test at all, and the registry could not say so

The 498-line suite beside it covers creation, the corpus, the status codes, the loop walk, update,
delete-by-audit, the list and the pattern rules. The single-row read was never called once, and nothing
noticed — because `_meta/conventions.test.ts` reads a file's endpoints out of its `describe` titles and
this file's are `admin redirects` and `pattern rules`, neither of which parses as an endpoint. All nine
endpoints in this bundle showed as untested in the inventory for the same reason, and this is the one
where the gap was real rather than cosmetic.

The same shape as `link-check.test.ts` and `short-links.test.ts` in this area: three of the four test
files in `admin-links` claimed zero endpoints.

## What it adds over the list

`getRedirectWithActor` is `findUnique` plus the same actor hydration, and the response is the same
`redirectResponseSchema` the list, the create and the update use. So the endpoint's contract is "one row,
identical in shape to how it appears everywhere else" — and S2 asserts exactly that against the create's
own echo, because a field present in one and absent in the other is a bug neither can show alone.

## Not applicable

`round-trip` (a read), `conflict`, `list`, `validation` (the only input is the path parameter;
`minLength: 1` is unreachable, an empty segment not matching the route at all), `ownership`
(instance-wide), `feature-gate`, `locale`, `ratelimit` (tier `authenticated-read`, derived and centrally
asserted).

| #   | Given / When                                                       | Then                                                                               | Class              |
| --- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------- | ------------------ |
| S1  | an exact redirect to an internal path                              | 200 with `sourcePath`, `target`, `targetKind` internal, `statusCode`, `provenance` | happy              |
| S2  | the same row, compared with the create's own body                  | the two bodies are equal field for field — one schema, three endpoints             | happy              |
| S3  | a pattern rule with a `sortOrder`                                  | 200 reporting `matchKind` pattern and the order it is evaluated in                 | happy              |
| S4  | an automatic redirect from a slug change                           | 200 with `provenance` AUTOMATIC and `actor` null — nobody made it                  | happy · pii        |
| S5  | an external, allow-listed target                                   | 200 with `targetKind` external and the absolute target                             | happy              |
| S6  | an id that never existed, then a deleted redirect's id             | 404 `NOT_FOUND` both times, byte-identical                                         | notfound           |
| S7  | the body read as raw text                                          | the declared fields only; no `passwordHash`, no `twoFactorSecret`, no full address | pii                |
| S8  | an admin lacking `content:manage`, then a customer, then no cookie | 403 `FORBIDDEN`, 403, then 401 `UNAUTHORIZED`                                      | forbidden · unauth |

## 🔴 S6's second half is the one worth having

An invented id and a just-deleted id must answer the same way. The invented one is trivially true. The
deleted one is what catches a soft delete arriving later, or a `SetNull` on the wrong relation leaving
the row readable after the DELETE reported 204 — which would make this endpoint the place a retired
redirect stayed visible.
