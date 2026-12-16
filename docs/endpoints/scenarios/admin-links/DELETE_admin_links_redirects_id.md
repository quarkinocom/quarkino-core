---
id: DELETE /admin/links/redirects/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/redirects.test.ts
dependsOn:
  - POST /admin/links/redirects
settings: []
i18n: n/a
notes: "A hard delete that must also stop the site redirecting — the row going is half the job, the cache bust is the other half."
---

# DELETE /admin/links/redirects/{id} — scenarios

- **Auth:** admin · **Permission:** `links.destroy` (expanded from `content:manage`)
- **Test:** `test/endpoint/admin/redirects.test.ts`

## The row is half the job

`deleteRedirect` removes the row and then calls `bustRedirects()`. Resolution reads through a Redis
cache with a TTL, so a delete that removed the row and did not bust would leave every visitor being
redirected by a rule that no longer exists, for as long as the TTL — and the operator would be looking
at a list that does not contain it. The invalidation is best-effort by design (a failed bust is bounded
by the TTL), which is the right trade and is also why the test has to assert the OBSERVABLE half rather
than the call.

S2 is that assertion: request the source, get the redirect; delete; request it again, get the ordinary 404.

## The lifetime hit count survives only in the audit

The audit row carries `sourcePath`, `target` and `hitCount`. That is deliberate on the same reasoning as
the short-link delete: the operator retiring a redirect has destroyed the only record of how much
traffic it was carrying, and "was this still earning its keep" is a question somebody asks afterwards.

## A second delete is a 404, and the sibling restore is not

`DELETE` answers 404 the second time while `POST /admin/links/not-found/{id}/restore` answers 200. The
difference is what the request means: "delete this row" is a statement about a row and the second one has
no row to act on; "put this back in the queue" is a statement about the state the operator wants, and it
is satisfied. Written down because the inconsistency looks like one and is not.

## Not applicable

`conflict` (a second delete is a 404 — S3), `list`, `validation` (the only input is the path parameter),
`ownership` (instance-wide), `feature-gate`, `locale` (204 has no body), `pii` (204 has no body),
`ratelimit` (tier `authenticated-write`, derived and centrally asserted).

| #   | Given / When                                                       | Then                                                                                | Class              |
| --- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------- | ------------------ |
| S1  | an existing redirect                                               | 204 with an empty body, and the row is gone for good                                | happy · round-trip |
| S2  | the source requested before and after the delete                   | a redirect, then the ordinary 404 — the site stops redirecting, not just the list   | round-trip         |
| S3  | the same id deleted twice                                          | 204 then 404 `NOT_FOUND`                                                            | notfound           |
| S4  | an id that never existed                                           | 404 in the standard envelope, never a 500                                           | notfound           |
| S5  | a redirect that had been followed, then deleted                    | the audit row carries the source, the target and the lifetime `hitCount`            | round-trip         |
| S6  | an automatic redirect from a slug change                           | 204 — a generated redirect is not a privileged kind and is deletable like any other | happy              |
| S7  | an admin lacking `content:manage`, then a customer, then no cookie | 403 `FORBIDDEN`, 403, then 401 — and the row is still there                         | forbidden · unauth |

## 🔴 S7 asserts the row survives, which is the half that can fail silently

A 403 proves the guard answered. It does not prove the guard answered BEFORE the work — a handler that
deleted the row and then checked the capability would return 403 and have deleted it. Since #78 the
guards run in `onRequest`, ahead of the handler and ahead of schema validation, so the ordering is
structural rather than incidental; S7 asserts the consequence anyway, because that is the property
somebody would lose by moving a check into a handler for a better error message.
