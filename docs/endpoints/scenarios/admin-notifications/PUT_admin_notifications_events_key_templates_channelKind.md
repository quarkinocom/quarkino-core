---
id: PUT /admin/notifications/events/{key}/templates/{channelKind}
auth: admin
feature: n/a
test: test/endpoint/admin/notification-templates.test.ts
dependsOn:
  - GET /admin/notifications/events/{key}/templates/{channelKind}
settings: []
i18n: an explicit `locale` writes a translation row; otherwise the instance default
notes: "#934 repaired — the pattern fields reach the service, an edit that does not mention them leaves them alone, an explicit null clears them, and the three pattern refusals are 422s naming their field."
---

# PUT /admin/notifications/events/{key}/templates/{channelKind} — saving an edit

- **Auth:** admin (`notifications.edit` ← `notifications:manage`) · **Feature:** none
- **Test:** `test/endpoint/admin/notification-templates.test.ts`

## Already covered elsewhere

M11 T11.3 proves that an edit is saved and marked customised, that the next render uses it, that an
undeclared variable is a 400, and that a disallowed tag or handler is sanitised on save. Referenced.

## The most ordinary request this endpoint will get

S1: `GET` the template the instance ships with, `PUT` back exactly what came back. An operator who
opens the editor and presses Save without typing anything is the commonest thing that will ever
happen here, and it only works because the ambient `siteName` is in the declared list.

## The three layers agree about patterns (#934, repaired)

They disagreed in a way each layer's own test would have called correct:

| layer                    | said                                                                            | did                                                         |
| ------------------------ | ------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `saveTemplateBodySchema` | `patternRef`/`patternArgs` are valid input, under `additionalProperties: false` | accepted them                                               |
| `putTemplate`            | —                                                                               | destructured `{ audience, subject, body }` and dropped them |
| `saveTemplateForAdmin`   | validated them three ways                                                       | wrote `patternRef: input.patternRef ?? null` on every save  |

So a pattern set through the API was accepted with a 200 and stored nowhere, and a pattern already
stored was erased by the next edit — including one that only changed the subject.

**S4 proves schema→service by its STATUS.** `email` supports no patterns, so if the fields reach the
service the request must be refused; a 200 could only mean they did not. **S5 proves write→read**: it
stores a pattern, edits something else, reads it back. Either repair alone passes a test written
against its own layer, which is what AC4 is guarding against.

### `patchedValue`, and the three states it distinguishes

omitted → unchanged · supplied → stored · `null` / `[]` → cleared. `?? null` collapses the first and
third, and the controller guaranteed the first, so every edit took the third branch.

### 🔴 The repair refused the exact edit it exists to allow

The first version validated the RESOLVED pattern rather than the supplied one — thorough-looking, and
it refuses a subject-only PUT on a row carrying a pattern: the resolution puts one back, the guard
opens, and the operator is told their kind does not support patterns about a value they never sent.
A carry-forward is not a submission. The guards open only when the request MENTIONS a pattern field.

### The refusals name their field (AC5)

A `patternRef` is a provider-side id this system cannot enumerate, so "unknown reference" has no
literal reading. What it can name is the FIELD: §1 of the contract standards makes a request-body
problem a **422 with `details.fields.<field>`**, and all three pattern refusals moved from 400 to
that. The route already declared 422.

### One scenario was unreachable, and is recorded rather than skipped

The `patternArgs`-undeclared guard needs a pattern-supporting kind — `sms` — and no declared event
declares an SMS channel, so `requireEvent` refuses before the guard is reached. The scenario was
written, found unreachable, and removed rather than left as a skip with a misleading name.

## S3 asserts that a refusal is atomic

M11 proves the 400 on an undeclared variable. What it does not assert is that nothing was written:
a partial save leaving the subject stored and the body rejected is the state an operator can neither
see nor undo.

## Sabotage, recorded as it happened

Removing the ambient-variable append was predicted to redden three scenarios — the event's
`GET {key}`, this document's `GET`, and S1 here. It reddened **six**. The three extras:

- **preview S1** and **S2 here** — through assertions I wrote, both of which use `{{siteName}}` in
  the body they submit or the output they check. These are the property failing.
- **S5 here** — through a **bystander**. Its payload reuses the shipped default's body as a fixture,
  and that body contains `{{siteName}}`, so the request 400s before it reaches the property S5 is
  about. Recorded rather than tidied away: a scenario that goes red for a reason it is not testing
  is a scenario whose red says the wrong thing.

## Scenarios

| #   | Class              | Expect                                                                             |
| --- | ------------------ | ---------------------------------------------------------------------------------- |
| S1  | happy              | 200 — the shipped default saves back verbatim                                      |
| S2  | happy · round-trip | 200 — an edit is stored and marked customised                                      |
| S3  | validation         | 400 — an undeclared variable, and nothing is written                               |
| S4  | validation         | 422 — a pattern on a kind with none, `details.fields.patternRef` (#934)            |
| S5  | round-trip         | 200 — an edit that does not mention the pattern leaves it, and the read returns it |
| S5b | round-trip         | 200 — an explicit `null` clears it, which is a different request                   |
| S6  | notfound           | 404 — an unknown event key, no template row created                                |
| S7  | forbidden          | 403 — the template is untouched                                                    |
| S8  | unauth             | 401 — no cookie                                                                    |
