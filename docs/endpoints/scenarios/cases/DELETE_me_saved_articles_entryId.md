---
id: DELETE /me/saved-articles/{entryId}
auth: user
feature: "—"
test: test/endpoint/dashboard/me-dashboard.test.ts
dependsOn:
  - POST /me/saved-articles
settings: []
i18n: n/a
notes: "🔴 Removing one that was never saved is a 204 — the caller asked for a STATE, and it is now true."
---

# DELETE /me/saved-articles/{entryId} — scenarios

- **Auth:** user
- **Depends on:** `POST /me/saved-articles`
- **Test:** `test/endpoint/dashboard/me-dashboard.test.ts`

## 🔴 There is no serialisation net on this whole surface

Every one of the seven responses in `me-dashboard.routes.ts` declares
`{ type: "object", additionalProperties: true }`. Fastify strips **nothing** on any of them, so the
explicit maps in `me-dashboard.service.ts` are the only thing shaping these payloads — which is why
every scoping assertion in this bundle is written over the **whole serialised body**.

## 🔴 AC 2, second half: deleting something never saved

A 204, not a 404 and certainly not a 500. The delete is a `deleteMany`, so "nothing matched" is a
successful no-op — and that is the right contract here rather than a leniency: the caller asked for
a **state**, _this article is not in my library_, and that state is now true. A 404 would make a
bookmark toggle report an error for pressing it twice.

The scenario also sends an id that is not an entry at all, because the handler never resolves the
entry — it deletes an edge keyed by `(userId, targetId, type)` — and a route that 500s on a
malformed id is the failure this row exists to catch.

## Scoped by the person, not by the article

`removeSavedArticle(userId, entryId)` puts both in the `where`. A `deleteMany` on the entry alone
would empty **everybody's** library of that article, from one member's bookmark toggle. S3 has one
account remove an article another has saved and asserts the other's row survives.

| #   | Given / When                                               | Then                                            | Class      |
| --- | ---------------------------------------------------------- | ----------------------------------------------- | ---------- |
| S1  | a saved article                                            | 204; the relation is gone and the list is empty | round-trip |
| S2  | 🔴 one never saved, then an id that is not an entry (AC 2) | 204 both — a no-op is the documented answer     | round-trip |
| S3  | 🔴 an article another account has saved                    | 204, and **their** row survives                 | ownership  |
| S4  | no credentials                                             | 401                                             | unauth     |

**Not applicable:** `validation` (no body; the id is a path parameter and an unknown one is a
no-op), `forbidden`, `notfound` (see above — absence is a 204), `conflict`, `feature-gate`,
`locale`, `list`, `pii` (204 has no body), `ratelimit` (app default).
