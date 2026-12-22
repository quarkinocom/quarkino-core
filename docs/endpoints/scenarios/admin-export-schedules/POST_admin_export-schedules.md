---
id: POST /admin/export-schedules/
auth: admin
feature: scheduled_exports
test: test/endpoint/admin/export-schedules.test.ts
dependsOn:
  - POST /admin/export-destinations/
settings: []
i18n: n/a
notes: "Everything a schedule delivers is resolved ONCE here, under one operator's grants, and it keeps delivering after those grants change."
---

# POST /admin/export-schedules/ — scenarios

- **Auth:** admin holding the exporter's own grant · **Test:** `test/endpoint/admin/export-schedules.test.ts`

## Authority that outlives its holder

A manual export discloses once, on request, with somebody watching. A schedule is a standing
instruction that discloses unattended, and everything it will ever send was decided in this one
request. That is why the columns are **resolved here into keys** rather than stored as a preset
reference: a saved column set is private and mutable, and a nightly file that dereferenced one at two
in the morning would change what it carries when somebody edits it.

`presetId` is not a column on the model at all, which is what makes that structural rather than a rule
somebody has to remember.

## 🔴 Two refusals that look alike and are not

AC 10 asks that a schedule naming a destination in **another organisation** be a 404 at creation. The
service is right about this and says so at `schedule.service.ts:239` — _"`getExportDestination`
answers 404 rather than 403 for another organisation's id"_.

**Nothing asserted it.** The existing case for it, `refuses a destination the creator cannot see`,
builds an operator who may run the exporter and holds nothing over destinations. That takes the
**permission** branch and asserts a 403; its own comment reads _"the id is real, and it is still a
404"_, which describes the organisation branch. A true-sounding sentence beside a green test that
exercises something else.

`S3` asserts both refusals **against each other**: a cross-organisation destination is 404, a
destination the caller may not see is 403, and the two status codes differ. A single scenario cannot
express that, which is why it is one scenario with both halves rather than two. Its non-vacuity check
reads the foreign destination successfully as its own owner, so the 404 is a narrowing rather than a
missing fixture.

Removing only the organisation narrowing — leaving the permission check in place — reddens `S3` and
nothing else.

## The reason is asked for before anything is written

A standing disclosure with no stated purpose is what Article 5(2) asks about, and asking at firing
time would be asking nobody. `S4` pairs the refusal with its control: an impersonal column set needs
no reason, so the refusal is about the columns rather than about the field being mandatory.

Whether the set identifies people is **decided by the gate** from the resolved columns, never asserted
by the caller — so `includesPersonal` cannot be a flag somebody sets.

**The other way too (F-247).** A reason on an impersonal set was saved, and the firing hands the
stored reason to the manual export's gate, which refuses a reason nobody needs: the schedule failed at
every firing. The save now goes through that same gate (`resolveExportReason`), so `S4b` is a 400
`transfer.reason_not_required` at once, and a blank reason is stored as none. A row saved before the
fix is not sent its reason at firing ("a schedule saved before F-247 with a needless reason still
delivers", in the firing suite).

| #   | Given / When                                                      | Then                                                                                 | Class        |
| --- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------ |
| S1  | a personal column set, then an impersonal one                     | 201 twice; resolved keys on the row, no preset reference                             | round-trip   |
| S2  | eleven malformed fields, an unknown key, a missing required       | 400 naming the field in `details.fields`; nothing written                            | validation   |
| S3  | a destination in another organisation; one the caller may not see | 404 and 403 — different answers, asserted together                                   | notfound     |
| S4  | personal columns with no reason, then impersonal with none        | 400, then 201                                                                        | validation   |
| S4b | 🔴 impersonal columns with a reason; then a blank one             | 400 `transfer.reason_not_required`, nothing written; then 201 with no reason (F-247) | validation   |
| S5  | the same file to the same bucket; the same signature elsewhere    | 409 naming the first; 201 in another organisation                                    | conflict     |
| S6  | the kill switch off, then on                                      | 400 saying which switch; 201 once it is back                                         | feature-gate |
| S14 | no credential                                                     | 401, and nothing written                                                             | unauth       |
| S15 | `?locale=fa`, `?bogus=1`, `?page=2`                               | all accepted — no querystring schema here; the BODY is closed                        | contract     |

**Not applicable:** `forbidden` in its own row — the 403 is half of `S3`, where it earns its place by
being contrasted with the 404. `ownership` — a schedule belongs to an organisation and to an exporter
gate, both covered above. `locale`, `list`, `ratelimit` — nothing translatable, not a collection, and
there is deliberately no `run now`, so no endpoint here triggers a file on demand.

**Perf:** pending — the coordinator benches per area after merge.

## What the firing suite owns, and where

Six of this bundle's criteria are properties of a sweep, and a sweep is not reachable from a request.
They are covered in `test/integration/export-schedules.test.ts` and are **not** re-asserted here:

| AC                                                                       | Where                                                                           |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| 1 — a preset edited afterwards changes nothing                           | `delivers what it resolved, even after the preset it came from changes`         |
| 2 — the creator loses the exporter ⇒ disabled, not quiet                 | `disables rather than delivering when the creator loses the exporter`           |
| 3 — the creator loses the personal-column right ⇒ disabled, not narrowed | `disables rather than NARROWING…`                                               |
| 6 — a firing is claimed by insert                                        | `refuses a second claim on the same instant even when the first is uncommitted` |
| 7 — a failed delivery retries and notifies after three                   | `when the far end is down`                                                      |
| 8 — the kill switch stops firings and says so                            | `the kill switch`                                                               |
| 9 — minutes past midnight in the reporting timezone                      | `counts the time from midnight in the REPORTING timezone`                       |
| F-248 — the firing builds its own file; no worker is given it            | `builds the file itself, so a worker taking the queued job cannot win it`       |

The endpoint half of AC 2 and AC 3 — that the surface **shows** why a schedule stopped — is `S8` on
the read.

## Round 2 of #7

`WEEKLY` needs `dayOfWeek` and `MONTHLY` needs `dayOfMonth`: a body without it (or with it `null`) is a **400** naming the field, asserted in `F-564` of `test/endpoint/admin/export-schedules.test.ts`; it was a 500 out of `nextRunAfter`. A firing whose job cannot be queued is released and tried again by the next sweep (F-565, `test/integration/export-schedules.test.ts`).
