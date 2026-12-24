---
id: GET /admin/security/ip-blocks
auth: admin
feature: n/a
test: test/endpoint/admin/security-observability.test.ts
dependsOn:
  - POST /admin/security/ip-blocks
settings: []
i18n: n/a
notes: "The surface is designed around LIFTING rather than blocking, because false positives are certain — corporate NAT and mobile carriers share addresses."
---

# GET /admin/security/ip-blocks — the active list

- **Auth:** admin (`security.list` ← `security:manage`) · **Feature:** none
- **Test:** `test/endpoint/admin/security-observability.test.ts`

## What the screen is for

The route file states the design: false positives here are **certain** rather than possible, because
corporate NAT and mobile carriers share addresses. So the surface is built around lifting — every
block is visible with its full context, a lift takes effect on the next request, and no block can be
permanent.

S1 asserts the two halves that make that possible: the reason travels with the row, and the raw
address does not. The second assertion is over the whole serialised body rather than a named field,
because a hash is what is stored — so a leak would have to come from somewhere other than the
column, and only a whole-body check can see it.

## Scenarios

| #   | Class        | Expect                                                                                                                |
| --- | ------------ | --------------------------------------------------------------------------------------------------------------------- |
| S1  | list · pii   | 200 — the reason and the expiry, no raw address                                                                       |
| S2  | forbidden    | 403 — an admin without `security:manage`                                                                              |
| S3  | unauth       | 401 — no cookie                                                                                                       |
| S4  | ownership 🔴 | 403 `security.instance_only` — an operator acting for one organisation (`test/endpoint/admin/security-reach.test.ts`) |
