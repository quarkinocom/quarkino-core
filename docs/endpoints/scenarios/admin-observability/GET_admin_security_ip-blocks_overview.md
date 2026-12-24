---
id: GET /admin/security/ip-blocks/overview
auth: admin
feature: n/a
test: test/endpoint/admin/security-observability.test.ts
dependsOn:
  - POST /admin/security/ip-blocks
  - POST /admin/security/ip-blocks/{id}/lift
settings: []
i18n: n/a
notes: "The count is asserted across a lift, so it is measured against a CHANGE rather than against a fixture that happens to be present."
---

# GET /admin/security/ip-blocks/overview — how many, and the trend

- **Auth:** admin (`security.list` ← `security:manage`) · **Feature:** none
- **Test:** `test/endpoint/admin/security-observability.test.ts`

## The count is asserted across a change

S1 reads the overview, lifts one block, and reads it again: two, then one. A single reading against a
seeded fixture would pass for a count that returns the number of rows in the table regardless of
state — which is exactly the bug an overview screen has, because nobody notices a number that is
merely too large until the day it matters.

## Scenarios

| #   | Class        | Expect                                                                                                                |
| --- | ------------ | --------------------------------------------------------------------------------------------------------------------- |
| S1  | happy        | 200 — the active count falls when a block is lifted                                                                   |
| S2  | forbidden    | 403 — an admin without `security:manage`                                                                              |
| S3  | unauth       | 401 — no cookie                                                                                                       |
| S4  | ownership 🔴 | 403 `security.instance_only` — an operator acting for one organisation (`test/endpoint/admin/security-reach.test.ts`) |
| S5  | happy        | 200 — `daily`: thirty days in the instance's zone, zeros included, automatic and manual apart                         |
