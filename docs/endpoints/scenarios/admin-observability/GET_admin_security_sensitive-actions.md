---
id: GET /admin/security/sensitive-actions
auth: admin
feature: n/a
test: test/endpoint/admin/security-observability.test.ts
dependsOn: []
settings: []
i18n: action labels are declared in code
notes: "`countersDegraded` is the one piece of state that changes what every threshold on the page means, and the field name says WHICH thing is degraded."
---

# GET /admin/security/sensitive-actions — the declared policies

- **Auth:** admin (`security.list` ← `security:manage`) · **Feature:** none
- **Test:** `test/endpoint/admin/security-observability.test.ts`

## The flag is the point of the endpoint

The route's own description says it: the response includes whether the counters are **degraded right
now** — "the one piece of state that changes what every threshold on this page actually means".

A page listing "block after 5 failures in 10 minutes" while the counters are degraded is showing a
policy that is not in force. S1 asserts the flag is present and boolean, beside the declared actions
themselves.

The field is `countersDegraded`, not `degraded`, and the name earns its length: on a page where
every number is a counter threshold, a bare `degraded` would leave the reader asking what is.

## Scenarios

| #   | Class        | Expect                                                                                                                |
| --- | ------------ | --------------------------------------------------------------------------------------------------------------------- |
| S1  | happy        | 200 — the declared actions and the counters' degraded state                                                           |
| S2  | forbidden    | 403 — an admin without the capability                                                                                 |
| S3  | unauth       | 401 — no cookie                                                                                                       |
| S4  | ownership 🔴 | 403 `security.instance_only` — an operator acting for one organisation (`test/endpoint/admin/security-reach.test.ts`) |
| S5  | locale       | 200 — each action by name in Persian for a Persian reader, in English for an English one, with its `labelKey`         |
