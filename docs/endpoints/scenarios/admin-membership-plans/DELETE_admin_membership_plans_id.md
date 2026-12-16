---
id: DELETE /admin/membership-plans/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/membership-plans.test.ts
dependsOn:
  - POST /admin/membership-plans/
settings: []
i18n: n/a
notes: "Works. Answers with the plan that was removed (#895, §6.5) — it used to answer `{}`, because its response schema declared no properties."
---

# DELETE /admin/membership-plans/{id} — scenarios

- **Auth:** admin · **Permission:** `membership_plans.destroy`
- **Test:** `test/endpoint/admin/membership-plans.test.ts`

## A plan somebody holds is withdrawn, never deleted

The foreign key is `RESTRICT`, and that is the point rather than an implementation detail: a
subscription is the evidence behind an invoice and has to keep naming what was bought. The service
counts the holders first so the refusal is a 409 with a message instead of a 500 with a constraint
name.

S2 is that scenario, and it asserts the plan is **still there** afterwards — a refusal that deleted the
row anyway would satisfy a status-only assertion.

## What a DELETE answers, settled once

`response: { 200: { type: "object" } }` — a schema with no `properties` serialises none, so the
service's `{ deleted: true }` reached the caller as `{}` and a client could not tell "deleted" from
"the body was empty". The same root cause as **#1042**'s four 500s, and deliberately left out of that
repair: what a DELETE answers is one decision rather than three, taken in **W7.12 / §6.5**.

**The entity that was removed**, which for a hard delete is its last state. The service now returns
`{ plan }` in the shape the reads serve, so a client renders "Gold removed" from this body rather
than from the list it has just invalidated. S1 asserts the envelope and the plan's identity.

## Not applicable

- `list`, `locale`, `feature-gate`, `ratelimit` — none apply to a delete of one record.
- `pii` — the body is empty.

## Scenarios

| #   | Given / When                                                   | Then                                                                                                       | Class      |
| --- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | A plan nobody holds                                            | 200 with `{ plan }` — the one that was removed (#895, §6.5) — and the row is gone                          | round-trip |
| S2  | 🔴 A plan with a subscription on it                            | 409, and the plan is **still there** — a refusal that deleted it anyway would pass a status-only assertion | conflict   |
| S3  | The same id twice                                              | 200 then 404 — a delete is not idempotent here, and the second answer is the ordinary not-found            | notfound   |
| S4  | Another organisation's plan, and an id that never existed      | 404 to both, identical bodies, and the other organisation's plan survives                                  | notfound   |
| S5  | An id longer than the schema's bound                           | 400 naming `id`                                                                                            | validation |
| S6  | No cookie, then a garbage token                                | 401 both times, and the plan survives                                                                      | unauth     |
| S7  | An operator holding `content:manage` and not `settings:manage` | 403, and the plan survives                                                                                 | forbidden  |
