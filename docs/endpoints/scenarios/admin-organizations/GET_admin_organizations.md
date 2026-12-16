---
id: GET /admin/organizations
auth: admin
feature: "—"
permission: organizations.list
test: test/endpoint/admin/organization-endpoints.test.ts
dependsOn:
  - POST /admin/organizations
settings: []
i18n: per-locale
notes: "Platform administrators only — enumerating the tenant list is the disclosure the acting-organisation refusal exists to prevent."
---

# GET /admin/organizations — scenarios

- **Auth:** admin, `organizations.list`, **and acting at root** · **Test:** `test/endpoint/admin/organization-endpoints.test.ts`

## Two gates, not one

The permission gate answers a question about the organisation the caller is **acting in**. This route
then calls `assertPlatformAdmin`, because the permission alone would let an organisation admin who
holds `organizations:manage` inside their own tenant enumerate every other one. That second gate is
what AC 2 is about, and it is covered next door in `organizations.test.ts`, referenced rather than
repeated.

## Scenarios

| #   | class             | actor          | expectation                                                           |
| --- | ----------------- | -------------- | --------------------------------------------------------------------- |
| S1  | happy · list      | platform admin | 200; the page envelope, every organisation including root             |
| S2  | validation · list | platform admin | 400 — `pageSize` beyond the maximum is **refused, not clamped**       |
| S3  | happy · list      | platform admin | 200 — `q` matches the **key** as well as the name, case-insensitively |
| S4  | forbidden         | bare admin     | 403                                                                   |
| S5  | unauth            | guest          | 401                                                                   |

S1 asserts `organizations.length === total` rather than a literal count, so a fixture that seeds
another organisation later does not redden a scenario that is not about it.

S3 puts both halves of the `OR` in one scenario deliberately. A filter that had lost its `key` clause
would pass a name-only assertion, and the key is the half that matters here: it is the value clients
send in `X-Organization`, so searching by it is how an operator finds the tenant a support ticket
names. Sabotage B dropped the `key` clause and reddened S3 alone.

## Existing coverage, referenced

`organizations.test.ts` proves that an organisation admin gets 403 on this route and that the
response body does not leak the other tenant's name — the disclosure test, which is stronger than the
status assertion and is not repeated here.
