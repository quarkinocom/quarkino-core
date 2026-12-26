---
id: POST /admin/i18n/bulk-translate/
auth: admin
feature: "—"
test: test/endpoint/admin/bulk-translate.test.ts
dependsOn:
  - POST /admin/i18n/bulk-translate/estimate
  - POST /admin/entries/
settings:
  - bulk_translate_max_entries
  - i18n_active_locales
i18n: n/a
notes: "🔴 The only single act in the product that can spend real money in one click — metered at 30/hour per actor, the estimate stays answerable after it is exhausted, and since #967 the confirm step can FAIL: send the quoted figures and a price that moved is a 409, not a silent charge."
perf:
  notBenchable: "metered — 30 an hour per actor, and every accepted call creates a run plus one child job per entry; a load test measures the limiter and leaves a few hundred queued jobs behind"
---

# POST /admin/i18n/bulk-translate/ — scenarios

- **Auth:** admin (`content.*.create` ← `content:manage`)
- **Test:** `test/endpoint/admin/bulk-translate.test.ts`

## 202, and why the status is part of the contract

The work does not happen in the request. One run row and one ordinary `TranslationJob` per entry are
written, each queued on the same `content-translation` queue a single translate uses, and the
response is `202` with the run id. A `200` here would say "done" about sixty things that have not
started, and the operator's next move — polling `GET /admin/i18n/bulk-translate/{id}` — would look
like paranoia rather than the documented flow.

## The meter is on the spend, not on the look

`POST /admin/i18n/bulk-translate/` is one of the nineteen entries in `METERED_ENDPOINTS`
(`src/config/rate-limit-tiers.ts`), which puts it in the `metered` tier: **30 an hour, keyed by
actor**, and deliberately not following the deployment ceiling — lowering `RATE_LIMIT_MAX` tightens
it, raising it does not loosen it. The estimate is not in that list and lands in
`authenticated-write` at the ceiling.

S13 asserts the pair, and the pair is the point: after the 31st start in an hour is refused, the
**same actor's estimate still answers 200**. That also tells the two possible 429s apart. The abuse
gate's refusal is byte-identical to the limiter's by design (#683) — same status, same code, same
message, same `retry-after` — so a test that only asserts "429" cannot say which one it got. A
caller-wide block would have refused the estimate too; a route-scoped meter does not.

## 🔴 An actor who may price the work can always start it

The route gates the estimate on `content.*.view` and the start on `content.*.create`, and that
distinction is **not expressible by any role today**. Permissions come only from expanding coarse
capabilities (`permissionsForCapabilities`, `expandAlias`); the single capability covering
`content.*` is `content:manage`, whose action set is `MANAGE` — every action, view and create
together. No `RoleCapability` row can grant one without the other.

That matters twice. It means the real bar on spending here is "may edit content", which is a much
wider population than "may spend money", and it means a `forbidden` scenario written as _"an
operator with view but not create is refused"_ is **inexpressible**: `asAdminWithout` would be
handed a permission string rather than a capability, return a fully privileged actor, and the
scenario would pass while asserting nothing. S14 is the tripwire — it fails the day some capability
grants one without the other, which is exactly the day somebody has to decide whether a read-only
content role may spend.

## 🔴 The confirm step can fail (#967)

The estimate prices a selection at the provider's price of **that moment**; this endpoint recomputes
the estimate itself and freezes that. Until wave 5 there was nothing to compare the recomputation
against — the start body was the estimate's body verbatim with `additionalProperties: false`, so the
quoted price was not in it. An operator shown €12 could start a €54 run and neither the 202 nor the
run row would say the number had moved. This instance has **no hard spend ceiling by design**
(T45.0a, the owner's call) and the controls are visibility ones instead, which makes this the one
place where a confirm step could silently confirm a different number than the one displayed.

Send `quotedCostMinor` and `quotedUnits` from the estimate. A disagreement is **409** naming both
figures; agreement starts the run and records the quote it matched.

**Both figures, not just the cost.** A cost alone collapses two causes into one number — the PRICE
moved (an admin edited the provider) or the SELECTION moved (something else translated an entry
first, so there is less to buy). They have different fixes, and the refusal can only say which
happened if it can compare both. S3b drives the second without touching the price.

**Any disagreement refuses, not only an increase.** A cheaper run is not a harm to the budget, but
the confirm step is not a budget control — it is the claim that what starts is what was agreed, and
a figure that dropped means the selection changed under the operator.

**Optional, and the absence is recorded rather than assumed.** Nothing sends these today; a required
field would break every existing caller to protect against a window none of them can detect. A start
with no quote still runs (S3c) and the run reads back `quotedCostMinor: null` — "this run confirmed
nothing" is a different fact from "confirmed and agreed", and it is the one the run row could not
previously express.

## Refusals happen before anything is written, and they are not one refusal

Four different ways this call can be told no, each before the first row:

| Refusal                                   | Status | Message key                              | Why it is separate                                                                                          |
| ----------------------------------------- | ------ | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| No translation provider configured at all | 400    | `automation.not_configured`              | An instance that was never set up. Nothing to price, nothing to call.                                       |
| Every configured provider's breaker open  | 400    | `translation_bulk.providers_unavailable` | A live outage. One 400 instead of sixty queued failures paid for in queue time (AC 2).                      |
| Nothing left to translate                 | 400    | `translation_bulk.nothing_to_do`         | A repeat. The second identical request refuses rather than quietly re-buying (AC 3).                        |
| The quote no longer holds                 | 409    | `translation_bulk.quote_expired`         | The figures moved under the operator. A conflict, not a bad request: the body was fine when it was written. |

Collapsing any two of them into one status with one message would make the operator's next action
unguessable: wait, configure a provider, accept that the work is already done, or re-estimate.

## 🔴 The real queue, not a double

`test/integration/bulk-translate.test.ts` mocks `src/lib/queue/queues.js`, so it asserts _what_ is
enqueued and never whether BullMQ accepts it. That gap is not hypothetical in this repository:
every notification enqueue in the system was rejected by BullMQ for months behind 193 files that
mocked the queue (BUG-NOTIFY-01), and the request still answered 2xx while nothing ran. This file
mocks nothing. S1 asserts the children are actually waiting on the real queue, and S5 asserts the
breaker refusal leaves it empty — an absence that a `vi.fn()` can only report about itself.

## Scenarios

| #   | Given / When                                                                                | Then                                                                                                                                                  | Class       |
| --- | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| S1  | Two translatable entries, one target locale, a healthy priced provider                      | 202 with `{id, jobs: 2, estimate}`; the run row exists, two `TranslationJob` children are `QUEUED`, and the **real** translation queue holds two jobs | happy       |
| S2  | A one-entry selection with an explicit `targetLocales: ["fa"]`                              | 202 with `jobs: 1` — a second, differently-shaped success, not one golden case                                                                        | happy       |
| S3  | 🔴 The provider's price is raised between the estimate and the start, and the quote is sent | 409 `translation_bulk.quote_expired` naming both figures and which one moved; **no run, no job, nothing queued**                                      | conflict    |
| S3b | 🔴 The price is untouched and the SELECTION shrinks, `quotedUnits` sent                     | 409 — a cheaper run refuses too, and the message says `units` moved, not `cost`                                                                       | conflict    |
| S3c | The quote is sent and still agrees                                                          | 202; the 202's figures are the charged ones, and the run reads back the `quotedCostMinor` it matched                                                  | round-trip  |
| S3d | The price is raised and **no** quote is sent (an existing caller)                           | 202 at the recomputed price; the run reads back `quotedCostMinor: null`, and a later price change still cannot rewrite the frozen figures             | round-trip  |
| S3e | `quotedCostMinor: "1200"`; `quotedUnits: -1`                                                | 400 `REQUEST_VALIDATION` with the field named — the new inputs are bounded like every other                                                           | validation  |
| S4  | No translation provider configured                                                          | 400 `automation.not_configured`; no run, no child, nothing queued                                                                                     | validation  |
| S5  | Every provider's breaker open (five transient failures)                                     | 400 `translation_bulk.providers_unavailable`; no run, no child, and the real queue is empty afterwards                                                | validation  |
| S6  | Every selected entry already has a sister in every target locale                            | 400 `translation_bulk.nothing_to_do`, and **no run row is created** — a refused repeat leaves no record to look like a spend                          | conflict    |
| S7  | One new entry beside one already-translated one                                             | 202 with `jobs: 1`; the run's `skipped` carries the done entry with reason `already_translated`, read back over HTTP                                  | round-trip  |
| S8  | One real entry and one id that does not exist                                               | 404 `entry.not_found`, and no run row — the 404 also happens before the write                                                                         | notfound    |
| S9  | `bulk_translate_max_entries: 2`, three entries                                              | 400 `translation_bulk.too_many`; the ceiling is the setting's, read at request time, not the schema's 200                                             | validation  |
| S9b | 🔒 `force`, two entries, one with a published version and no `content.*.publish` (#258)     | that entry in `skipped` with `published_needs_publish`; the other goes on                                                                             | `forbidden` |
| S10 | An unknown key in the body; `entryIds: []`                                                  | 400 `REQUEST_VALIDATION` with `details.fields` — there is no `confirm` flag, because confirmation _is_ calling this endpoint                          | validation  |
| S11 | No cookie; a garbage token; a signed-in customer                                            | 401, 401, 403 — three distinct answers, and no `details.fields` on any of them                                                                        | unauth      |
| S12 | An admin whose role does not hold `content:manage`                                          | 403, and no run row — the gate is in `onRequest`, ahead of the body                                                                                   | forbidden   |
| S13 | 30 starts by one actor, then a 31st, then that actor's estimate                             | The 31st is 429 `RATE_LIMITED` with `retry-after`; the estimate still answers 200 — the meter is on the spend, and the refusal is route-scoped        | ratelimit   |
| S14 | The capability vocabulary, expanded                                                         | No capability grants `content.*.view` without `content.*.create` — the estimate/start gate split is inert today, and this says so when it stops being | forbidden   |
| S15 | The 202 body and the run row, serialised                                                    | No `requestedById`, no actor email, no entry title or field text anywhere in the body — figures and ids only (two layers: the mapper and the schema)  | pii         |

**Not applicable.** `ownership` — the run belongs to an organisation, not a user; the tenancy
scenario lives on the read, where a foreign run is fetchable by id. `list` — not a collection.
`locale` — the response is figures; the refusal messages are localised by the shared error handler,
which has its own tests. `feature-gate` — the route declares no gate of its own, but the start asks `content_automation`
itself (F-333): off answers 400 `automation.disabled` at once and writes no run or job.

## Cross-references, not copies

The **economics** are `test/integration/bulk-translate.test.ts`: the memory's share priced apart, the
per-entry isolation that makes a partial run `PARTIAL` and rolls nothing back, and the repeat that
skips. Those call the service directly. Everything in the table above is a claim about the HTTP
surface — the status, the envelope, the gate, the meter, the real queue — which that file cannot
make.

## Refused at the start, not half way (F-333, F-334)

The start asks the kill switch before anything is written, so a switched-off feature is a 400
`automation.disabled` and no run, and not a 202 followed by FAILED children. It also counts the calls
the run needs (`estimate.calls`: one per entry per target language) against what the operator, and the
instance, have left of this hour's allowance. A run that cannot finish is a **422**
`automation.run_exceeds_hourly_limit` with `details.needed` and `details.remaining`, and creates no
run, no job and no queue entry.
