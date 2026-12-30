---
id: POST /admin/report-schedules/
auth: admin
feature: "—"
test: test/endpoint/admin/report-schedules.test.ts
dependsOn: []
settings:
  - reports_timezone
i18n: n/a
notes: "🔴 A standing disclosure: nothing about the creator's authority is stored, because every firing re-resolves it. The route declares NO permission — the gate is per report, one layer in."
---

# POST /admin/report-schedules/ — scenarios

- **Auth:** admin (no route permission — gated per report by `holdsReportPermission`, one layer in)
- **Test:** `test/endpoint/admin/report-schedules.test.ts`

## What makes this surface different from every other admin write

Every other admin endpoint answers _may this operator do this now_. A schedule answers _may this still
be happening in six months_, and the failure mode is silent: a correctly-shaped file keeps arriving,
with the right figures in it, for somebody who should no longer be receiving them.

The control is that **nothing about permission is stored**. A schedule carries a report key, a filter
set, a cadence and a list of recipient accounts — and no snapshot of what the creator was allowed to
do, which would look like a harmless denormalisation and would be the defect. Every firing re-resolves
the creator's grants (may this run at all) and each recipient's (what does this person receive).

That claim is asserted over the table's columns in `test/integration/report-schedules.test.ts` and the
firing behaviour with it. This document covers what the HTTP surface owes: the shape of the refusals,
and that each one happens before anything is written.

## The route declares no permission, deliberately

There is no `requirePermission` on this file. The gate is **per report** — the stock report is
`inventory.report`, revenue is `orders.report` — and a route-level guard can only name one, so an
operator allowed to schedule the stock report would first have to be handed the shop's revenue. The
enforcement is in the service, against the same helper the run path uses.

The visible consequence is that the three endpoints refuse the _same_ lack of authority in three
different shapes, and since wave 4 all three hide rather than confirm:

| Endpoint    | An operator who may run no reports gets                              |
| ----------- | -------------------------------------------------------------------- |
| `GET /`     | **200** with an empty list — the list hides what it may not show     |
| `POST /`    | **404** — the same answer an unknown report key gets (#998, was 403) |
| `GET /{id}` | **404** — its existence is not theirs to learn                       |

## ✅ The one refusal that disclosed something — #998, decided in wave 4

`assertWritable` resolves the report **before** checking the permission, so a real report key the
caller may not use answered 403 while an unknown key answered 404. `GET /admin/reports` publishes
only the reports a caller may run, so that pair recovered the withheld ones a guess at a time.

**Decided: hide it here too.** An actionable refusal is worth something on a write — an operator who
typed a real key could be told which grant to ask for — but every READ on this surface had already
chosen secrecy for the same information, and a catalogue hidden in one place and confirmed in another
is hidden nowhere. The refusal carries `params: { key }` so the two bodies are byte-identical.

The rule generalises past this endpoint and is enforced by
`test/endpoint/_meta/catalogue-refusals.test.ts`.

## The day fields say what they do (#999, repaired in W7.8)

`dayOfWeek` published _"Required for WEEKLY and refused otherwise"_ and `dayOfMonth` the same for
MONTHLY. Neither half was true: the controller **defaults** the relevant one and **nulls** the other,
so a WEEKLY schedule created without `dayOfWeek` fires on Mondays.

**The descriptions changed, not the behaviour**, and the split is worth stating because the two
halves have different provenance. The nulling was decided — `inputFrom` argues for it in its own
docblock: the database refuses a WEEKLY row carrying a day of the month, and a caller who sent both
is better told what they got than refused on a constraint whose message names a check. The response
does show the null. The defaulting was not decided anywhere; it is a `?? 1` that keeps a non-null
column filled. Monday is a defensible value for it — ISO-8601 starts the week there, and a weekly
report covering the previous week lands on it — but nothing said so, and a published "required"
meant a client generated from this document would refuse a body this API accepts.

The conditional default cannot be a JSON Schema `default`: that keyword has no way to say _only when
`cadence` is WEEKLY_, and AJV would fill it under every cadence. So it is prose, and S4 asserts the
prose against the behaviour in one scenario — the sentence is read back out of the generated
document, not out of the schema module, because the document is what the client is built from.

🔴 The stricter reading — refuse a `dayOfMonth` sent with a WEEKLY cadence, require the matching one
— stays available and was not taken. It refuses bodies that work today for a caller who is already
told what was stored, and W7.8's whole subject is declarations that disagree with code, not code
that disagrees with taste.

## The duplicate refusal names the schedule, and the audience is a set

Two schedules that deliver exactly the same thing to exactly the same people are refused with the
existing schedule's **id** in the message — "already exists" without one leaves the operator hunting a
list for something they cannot describe. The signature sorts the recipient ids, so the same audience in
a different order is the same audience, and the name is deliberately **not** in the digest: two
schedules that deliver the same file to the same people are duplicates whatever they are called.

## Scenarios

| #   | Given / When                                                                                                      | Then                                                                                                                                                       | Class      |
| --- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | A DAILY schedule for a report the caller may run, one permitted recipient                                         | 201 with the stored row, `isEnabled: true`, a `nextRunAt`, the recipient named by **account and address**                                                  | happy      |
| S2  | A MONTHLY schedule with `dayOfMonth: 28`, `format: "XLSX"`, an explicit `sendAtMinute`                            | 201 — a second, differently shaped success, with the day and the format round-tripped                                                                      | happy      |
| S3  | The created row, read back over `GET /{id}`                                                                       | Every field as sent, and **no** column describing the creator's authority — the control this surface exists for                                            | round-trip |
| S4  | WEEKLY with no `dayOfWeek`; MONTHLY with no `dayOfMonth`; WEEKLY carrying both                                    | 201 each time — day 1, day 1, and the other day nulled — and the PUBLISHED description says exactly that (#999)                                            | validation |
| S5  | An operator who may not run the named report                                                                      | **404 — byte-identical to S6**, and no row written (#998, decided)                                                                                         | notfound   |
| S6  | A report key that does not exist                                                                                  | 404 naming the key — and S5 now answers the same, so the two cannot be told apart (#998)                                                                   | notfound   |
| S7  | A recipient account that may not run the report itself                                                            | 400 naming every such recipient, by name in `details.recipients [{userId, name}]` — a schedule may not send somebody figures they could not have asked for | validation |
| S8  | `recipientIds: []`; a missing `name`; an unknown body key; `recipientEmails: [...]`                               | 400 `REQUEST_VALIDATION` with `details.fields` — there is no address field anywhere on this surface (AC 4)                                                 | validation |
| S9  | A filter the report does not declare                                                                              | 400 naming the report and the filter, never ignored                                                                                                        | validation |
| S10 | A second schedule delivering the same report, filters, cadence and audience (reordered)                           | 409 naming the first schedule's id — the same audience in a different order is the same audience (AC 7)                                                    | conflict   |
| S11 | The same signature created in another organisation                                                                | 201 — the duplicate rule is per organisation                                                                                                               | ownership  |
| S12 | No cookie; a garbage token; a signed-in customer                                                                  | 401, 401, 403, with no `details.fields`                                                                                                                    | unauth     |
| S13 | 🔒 A recipient holding the report's right at the root, not a member of the schedule's organisation; then a member | 400 `report_schedule.recipient_not_permitted` for the first; 201 for the member (**F-081**)                                                                | ownership  |

**Not applicable.** `list` — not a collection. `locale` — the response carries no translatable text.
`pii` — it carries recipients' e-mail addresses **by design** (a panel must show who receives a
standing disclosure) and the creator as an actor object; what it must not carry is a permission
snapshot, which is S3. `feature-gate`, `ratelimit` — none declared, and worth stating: there is no _run
now_ on this surface, so nothing here delivers a file on demand.

## Who a firing delivers to, and what — F-081, F-082, F-256

A recipient's right is the one they hold **in the schedule's organisation**, resolved as a request
of theirs acting there would resolve it: memberships, that organisation as the acting one, their
capabilities narrowed to it. That is asked when the schedule is written (S13) and again at every
firing, for the creator as well, so somebody who has left the organisation receives nothing
(`test/integration/report-schedules.test.ts`, "F-081").

The file leaves personal columns out for every recipient (**F-256**). "What this recipient may see"
included them for somebody holding the personal-column right, and a personal export needs a reason
typed for it, which a schedule cannot state; that recipient was refused the file outright.

The anomaly alert is evaluated once, as the creator, so it carries the creator's figure. It goes only
to a recipient whose own run reaches at least as far (**F-082**): not an `:own` grant under a creator
who sees every row, not one organisation under a creator who sees all of them. Such a recipient still
receives their own file (`test/integration/report-anomaly-alerts.test.ts`, "F-082").

## A firing builds its own file — F-248

The firing asked for the export the way a person does, which also queued it, and then built it
itself. A live worker could claim the job first; the firing's run then found it taken, and the
collection link goes only to whoever built the file, so the recipient was counted refused. The
firing now asks without queuing (`enqueue: false`), as the export schedule's does
(`test/integration/report-schedules.test.ts`, "F-248", where the worker claims the job inside the
queue's `add`).

## Cross-references, not copies

`test/integration/report-schedules.test.ts` (705 lines) owns the semantics of every acceptance
criterion — the column-level absence of a stored grant, the disable on a creator's demotion, the
recipient refused when their own access narrows, the sweep's insert-claim under concurrency, the
export link bound to its recipient, and the reporting-timezone arithmetic. None of it is repeated
here; this bundle adds the HTTP layer those tests never touch.
