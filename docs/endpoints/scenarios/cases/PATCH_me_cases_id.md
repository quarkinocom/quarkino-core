---
id: PATCH /me/cases/{id}
auth: user
feature: "—"
test: test/endpoint/cases/cases.test.ts
dependsOn:
  - POST /me/cases/
settings: []
i18n: n/a
notes: "🔴 The edit gate is `submittedAt`, not the status list — recorded because AC 1 words it the other way."
---

# PATCH /me/cases/{id} — scenarios

- **Auth:** user
- **Depends on:** `POST /me/cases/`
- **Test:** `test/endpoint/cases/cases.test.ts`

## 🔴 The gate is the timestamp, not the status

AC 1 says _"editing is allowed only in the documented pre-submission statuses"_. The implementation
does not read the status list at all:

```ts
if (row.submittedAt) throw new ConflictError({ messageKey: "case.a_submitted_case_can_no_longer" });
```

The two agree for every case that only ever moves forward, which is every case the customer-facing
API can produce. They part company the moment an operator moves a case **backwards** — to a
"needs more information" status, say. `submittedAt` stays stamped, so the case stays uneditable,
and the customer cannot answer the question they were asked.

That is a product decision rather than a defect, and it is not this bundle's to make: recorded here
so the next person meets it as a known shape rather than as a surprise, with the current behaviour
asserted so that changing it is deliberate.

## The second half of AC 1 is the one that can fail quietly

_"a submitted case refuses `PATCH` **and keeps its persisted values**"_. A refusal that had already
written would satisfy every status-code assertion and lose the answers the person actually
submitted. S2 reads the row back afterwards.

The same applies to a refused edit on a stranger's case: S4 compares the whole row before and after,
so "refused" is distinguished from "attempted and rolled back".

## An edit re-validates against the intake form

Sending `{}` empties the required answer, and that is a 422 — the same validator the create runs.
Without it a case could be edited into a state it could never have been created in, and the submit's
re-validation would be the first thing to notice, at the worst moment.

| #   | Given / When                                              | Then                                                  | Class      |
| --- | --------------------------------------------------------- | ----------------------------------------------------- | ---------- |
| S1  | the owner edits a draft (AC 1)                            | 200; the answers are replaced and a fresh read agrees | round-trip |
| S2  | 🔴 the case has been submitted (AC 1)                     | 409 **and** the persisted answers are unchanged       | conflict   |
| S3  | a **different** input: an edit emptying a required answer | 422; the stored answer survives                       | validation |
| S4  | 🔴 a stranger's case id (AC 3)                            | 404; the row compares **equal**, `updatedAt` included | ownership  |
| S5  | a body with no `data`, then one with an extra property    | 400 naming `data`, then 400                           | validation |
| S6  | no credentials                                            | 401                                                   | unauth     |

**Not applicable:** `forbidden` (ownership is a 404), `notfound` (S4 is the same shape; the plain
unknown-id case is covered on the detail endpoint, which shares the lookup), `feature-gate`,
`locale`, `list`, `pii` (the same DTO as the detail), `ratelimit` (app default).
