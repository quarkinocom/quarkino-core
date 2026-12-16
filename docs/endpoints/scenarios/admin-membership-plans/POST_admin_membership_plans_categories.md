---
id: POST /admin/membership-plans/categories
auth: admin
feature: "—"
test: test/endpoint/admin/membership-plans.test.ts
dependsOn:
  - GET /admin/membership-plans/categories
settings: []
i18n: n/a
notes: "🔴 Answers 500 on success, having created the category (#1042). Creating one twice then answers 409, which is how the first success is discoverable at all."
---

# POST /admin/membership-plans/categories — scenarios

- **Auth:** admin · **Permission:** `membership_plans.create`
- **Test:** `test/endpoint/admin/membership-plans.test.ts`

## 🔴 The 500 that creates the row (#1042)

`201: planCategoryResponseSchema` describes `{ id, key, name }`; `postPlanCategory` sends
`{ category }`. The category is created, the serialiser raises, the operator sees
`Something went wrong`.

S1 pins the pair, and the pinning matters here more than on the plan create: a category is the first
thing an operator makes on this surface, so **the very first request anyone sends to the membership
feature fails**, and the second one tells them the thing they were told did not happen already exists.

## The key is normalised before it is checked for a clash

`requireKey` trims and lower-cases, then matches `^[a-z0-9][a-z0-9_-]{1,63}$`. So `"  Tier  "` and
`"tier"` are the same key, and the second one is a 409 rather than a second row. S4 sends the padded,
capitalised form against an existing lower-case key and asserts the conflict — a uniqueness check that
ran before normalisation would let both in, and the exclusivity rule would then have two categories
where the operator sees one.

## Not applicable

- `list` — not a collection read.
- `notfound` — nothing is looked up by id.
- `locale`, `feature-gate`, `ratelimit` — nothing translated, no flag, not rate-limited.
- `pii` — the response cannot be read at all (#1042); the same DTO is asserted on the categories list.

## Scenarios

| #   | Given / When                                                   | Then                                                                                               | Class      |
| --- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ---------- |
| S1  | 🔴 A valid category                                            | **500** — and the category exists, read back through the categories list (#1042)                   | round-trip |
| S2  | A key with capitals and padding                                | persisted lower-cased and trimmed, which is what the clash check later compares against            | round-trip |
| S3  | A key already in use                                           | 409, and there is still exactly one row with that key                                              | conflict   |
| S4  | 🔴 `"  TIER  "` against an existing `tier`                     | 409 — normalisation happens **before** the uniqueness check, so one category cannot become two     | conflict   |
| S5  | A key containing a space, then one starting with a hyphen      | 422 naming `key` — the pattern is enforced in the service, since the schema only bounds the length | validation |
| S6  | `name` omitted, then an unknown field                          | 400 each, naming the field                                                                         | validation |
| S7  | No cookie, then a garbage token                                | 401 both times, and nothing is written                                                             | unauth     |
| S8  | An operator holding `content:manage` and not `settings:manage` | 403, and nothing is written                                                                        | forbidden  |
