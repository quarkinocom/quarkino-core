---
id: GET /admin/people/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/people.test.ts
dependsOn:
  - GET /admin/people/
settings: []
i18n: n/a
notes: "404 for somebody who did nothing here, exactly as for an id nobody has."
---

# GET /admin/people/{id} — one of the acting organisation's people

- **Tier:** 4 · **Auth:** admin (`users.view` ← `users:manage`, `users:read`) · **p95:** see the bench record
- **Test:** `test/endpoint/admin/people.test.ts`

The row of the list, with each module's full figures. The account behind the person is at
`GET /admin/users/{id}`, for whoever speaks for the instance.

| #   | Given / When                                              | Then                                            | Class              |
| --- | --------------------------------------------------------- | ----------------------------------------------- | ------------------ |
| S1  | somebody who ordered here                                 | 200; the relations, the contacts, the summaries | happy              |
| S2  | 🔴 the whole body                                         | nothing of the account but the name             | pii                |
| S3  | 🔴 a person of another organisation, and an id nobody has | the same 404 `user.not_found`                   | ownership          |
| S4  | no session, then an operator without the permission       | 401, 403                                        | unauth + forbidden |

**Not applicable:** `list`, `validation`, `round-trip`, `conflict` (read-only), `locale`, `feature-gate`, `ratelimit`.
