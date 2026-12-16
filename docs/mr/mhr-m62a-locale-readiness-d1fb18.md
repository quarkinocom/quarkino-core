# M62a — Locale Readiness

Three tasks, one subject: does the product speak the instance's calendar in both directions, and
can it hand a customer a document that reads correctly in their script?

- **T62.2** (#405, out) — one instance calendar; the six call sites that pin `calendar: "gregory"`.
- **T62.3** (#405, in) — accepting a civil date: `Intl` formats and does not parse.
- **T62.5** (#316) — the invoice a customer can hold; renderer decided by T62.5a's measurement.

Closes #405
Closes #316

## Summary

The instance now speaks its own calendar in both directions, and hands a customer a legal document
they can hold. T62.2 turns the report-only calendar into ONE instance-wide setting resolved through
one chain (ten call sites were silently pinning Gregorian — each is now a named, argued spelling).
T62.3 makes civil dates acceptable INPUT in a declared calendar — `Intl` formats and does not
parse, so a Persian operator could read `1405-01-01` everywhere and type it nowhere. T62.5 renders
invoices and credit notes to PDF on a pinned Typst toolchain — RTL-correct, calendar-correct,
deterministic — behind a queued render lifecycle and a customer download endpoint.

## Scope

All of M62a (`docs/milestones/M62a-locale-readiness.md`): T62.2 + T62.3 (#405), T62.5 with its
T62.5a spike (#316). Eleven commits, one per sub-task; each issue is closed by its own commit as
well as by this description.

## Key changes

- **Settings**: `instance_calendar` supersedes `reports_calendar` (migration `20260905100000`);
  resolution is one chain, override → instance → gregory.
- **Date core** (`period.ts`): `toGregorianCivil` — a bounded inverse of `Intl` with two proven
  refusal paths; `gregorianCivilDate` / `resolvedReportPeriodOptions` name the two legitimate
  spellings of "which calendar".
- **List layer**: `defineListContract` gains `calendarAwareDates`; `dateCalendar` refuses
  structurally on unflagged contracts; the 51-name UNWIRED debt map is #708's ledger.
- **Reports**: `windowCalendar` on run + export; civil days canonicalise BEFORE the cache key, so
  both spellings of one window share one cache entry (asserted via `cache.cached`).
- **Renderer** (`src/services/invoice/render/`): pure — writeless by module graph, two-layered;
  Typst v0.15.1 + Noto Naskh Arabic v2.016 pinned by sha256 (the font pin guards a bisected
  extraction regression); a glyph-coverage gate, because neither the exit code nor extraction can
  see a missing glyph — measured.
- **Lifecycle**: `legal_document_renders` (migration `20260905100001`) — cache rows with a
  `pdfSha256` determinism receipt; queue `invoice-render`, worker + 90-day sweep.
- **Endpoint**: `GET /me/orders/:id/documents/:documentId/pdf` (joined bundle T30.92) — AC 5
  refusals compared for equality, one-202 retry contract for everything not READY.
- **Toolchain**: CI `before_script` on every shard + `vendor/` cache keyed on the vendor script's
  hash; the runtime image rebuilds the toolchain from pins. `pdftotext` deliberately stays OUT of
  the runtime image — extraction is the test suite's instrument, not the renderer's.

## Testing & verification

719 test files green locally; the pre-push `npm run gate` receipt is the first note on this MR
(dated, per step, naming the sha). Fourteen sabotage passes (S1–S14) with predictions written
before each run — two honest misses recorded as found (S4, S6), one guard gap S12 exposed and
closed, and one vacuous pass caught by its positive-control neighbours (now lane-contract §4g).
`spec:diff`: **no breaking changes** — additive parameters and one new endpoint.

## Migrations & ops

Migrations `20260905100000` (setting supersede, value carried) and `20260905100001` (render rows).
New queue `invoice-render` (worker + daily sweep; retention 90 days). The runtime image now vendors
Typst + fonts at build and fails closed without them. Terminal render failure is a marked log line
plus the FAILED row — deliberately NOT a notification event (argued in `render.service.ts`).

## Security 🔒

Cross-customer document ids are refused without disclosing existence — asserted as an EQUALITY of
refusal bodies. The renderer is injection-proof at the string-literal boundary (hostile `#import`
probes pinned) and structurally writeless (AC 2, two layers, both sabotaged red). Supply chain:
sha256 fail-closed on both artefacts, verified even on cache hits. The download endpoint declares
its rate tier (30/10min).

## Reviewer guide

Start with `src/services/settings/report-settings.ts` (the chain), `src/utils/period.ts`
(`toGregorianCivil`'s two refusal paths), then the boundary between `src/services/invoice/render/`
(pure) and `render.service.ts` (lifecycle — the Prisma side). Everything below this line is the
lane's full chronological record: per-task detail, every sabotage prediction against its result,
and every coordinator ruling as applied.

## Checklist

- [x] All ACs verified per task section; T62.5 DoD (licence, image cost, CVE story) recorded
- [x] Green gate — receipt in the first MR note, per step, naming the pushed sha
- [x] OpenAPI + inventory + bundles + collection regenerated and checked
- [x] No AI trace

---

## T62.5a — the renderer spike (D62.5): **Typst passes — take Typst**

Typst 0.15.1 tied Chromium 20–20 on token fidelity for a real Persian invoice; the residual
extraction differences were proven to be poppler's own bidi-neutral reconstruction (byte-identical
across engines via `pdftotext -bbox`), Typst is byte-deterministic under a pinned creation
timestamp, and costs 0.08 s / 27.6 MB against Chromium's 0.33–0.37 s / ~216 MB — with core Typst
only, no community bidi packages. The full extraction tables, probe list and timing table are in
this file's `dde9563e` revision (spike commit); the four coordinator rulings that stand for T62.5:

1. The tie is a TIE — the table says so, not "Typst wins on fidelity".
2. AC 3 pins the poppler-residue tokens by name (`()٪۹`-class, `€ ۱٬۲۹۰٫۷۵` order) with an NFKC
   tier and reversal probes — residues are asserted where they occur, never normalised away.
3. The silent-font hazard needs an INDEPENDENT glyph-coverage failure, sabotaged by building
   without the font and watching it go red.
4. Vendoring: pinned version + sha256, fail-closed on mismatch, URL+version+hash in one place —
   for the binary AND the font.

## T62.2 — built

**The setting.** `instance_calendar` **supersedes** `reports_calendar` — migration `20260905100000`
renames the row, an operator's chosen value carried across (an instance that had picked Persian for
its reports keeps it, now instance-wide). Superseded rather than layered because the seeded
`reports_calendar` row holds a valid Gregorian value, so any fallback chain through it would stop
there and the instance-wide setting behind it would be dead on arrival — the
looks-overridable-but-is-not shape from the lane contract, § 2. Per-run divergence stays sanctioned
and explicit: the `calendar` query parameter and a schedule's own stored `calendar` column override
per call, through one chain (`resolveReportCalendar(override) → instance_calendar → gregory`).
Classification (AC 6): `commerce` group — `INSTANCE_ONLY_GROUPS` — its reason string now names
`instance_calendar`; a tenant may NOT choose their own calendar, stated not implied. T62.1 has not
landed; this is the intended classification per the breakdown.

**The ten pinned sites** collapsed into two named spellings, so the pin is visible at every site:

- `gregorianCivilDate(at, timeZone)` (new, in `period.ts`) — for day boundaries (calendar-invariant:
  both calendars begin days at local midnight) and civil values fed to `zonedTimeToUtc` /
  `Date.UTC` stepping (Gregorian-native arithmetic). Sites: `range.ts` ×4, `series.ts:47` (walk
  start only — its emitted keys already used `options.calendar`), `schedule-cadence.ts` walk +
  window, `civilDayKey`.
- `resolvedReportPeriodOptions(override?)` (new, in `report-settings.ts`) — for everything whose
  result follows the instance: `prepareRun`, all 7 `nextRunAfter` call sites (4 report-schedule + 3
  export-schedule), and `taxReport`/`salesReport`'s omitted-`period` default (previously the
  UTC-Gregorian pin that let the dashboard widget and the report API disagree about a month).
- `zonedDayKey` was a fourth private copy of `civilDayKey`; it now delegates.

**The behavioural fixes**: MONTHLY schedules fire on the day-of-month of the schedule's calendar
(`fires()` reads two civil views of one day: Gregorian for the weekday mechanism, the schedule's
calendar for the day-of-month promise); `taxReport` with no `period` — the dashboard's exact call
shape — resolves the instance instead of pinning UTC-Gregorian. Schema enums for `calendar` now
derive from `REPORT_CALENDARS` (3 sites, `spec:diff` confirmed byte-neutral: "No contract
changes").

**Disposition table (AC 2)** — the ten production literals:

| site                            | disposition                                                                                                                           |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `range.ts:34,60,74,96`          | keep-Gregorian, mechanism (day boundaries / `Date.UTC` stepping) — now spelled `gregorianCivilDate`; file header carries the argument |
| `range.ts:40` (`zonedDayKey`)   | keep-Gregorian, contract key — now delegates to `civilDayKey`                                                                         |
| `series.ts:47`                  | keep-Gregorian, mechanism (walk start; emitted keys follow the report's calendar)                                                     |
| `schedule-cadence.ts:75`        | keep-Gregorian, mechanism (probe walk)                                                                                                |
| `schedule-cadence.ts:84`        | **RESOLVED** — day-of-month now read in the schedule's calendar (AC 5)                                                                |
| `schedule-cadence.ts:140`       | keep-Gregorian, mechanism (day-count window; ISO bounds per `windowBounds` contract)                                                  |
| `period.ts:128` (`civilDayKey`) | keep-Gregorian, storage key — its own comment already argued it                                                                       |

Plus one implicit site outside the ten: `usage.service.ts` `spendThisMonth`/`startOfMonth` — ops
metering month, stays Gregorian **by requirement** (the vendor's billing cycle is Gregorian; an
alert cut differently from the bill it guards would be wrong on a Persian instance too).

**Tests** (all boundary-dated, late March — 1 Farvardin 1405 = 2026-03-21 pinned by executing
Intl): `schedule-cadence.test.ts` +5 Persian cases (15 total) · `instance-calendar.test.ts` (new,
5: AC 1 both-surfaces agreement, AC 4 unconfigured-unchanged, exit-criterion-4 language≠calendar,
AC 5 stated-next-run, schedule-override-beats-instance) · `calendar-pinning.test.ts` (new, 4: AC 3
structural guard with positive control, named corpus, wider-net cross-check per §4i).

**The wider net caught two real things while being written**: the report schemas hand-wrote the
calendar union (now derived from `REPORT_CALENDARS` — one declaration), and `format:check` flagged
two `main` docs files (`lane-contract.md`, `M62a-locale-readiness.md`) — the coordinator's, not
touched here, reported instead.

### Sabotage plan for T62.2's guards (S1–S5)

Predictions were written before running — S1 literal-reinsertion, S2 corpus-narrowing (§4i), S3
regex-break vs the positive control (§4i), S4 `fires()` reverted to Gregorian MONTHLY, S5
`taxReport` re-pinned to UTC-Gregorian — each naming its expected failing tests. The outcome
paragraph at the end of this document records them against what actually failed; S4's miss is
kept verbatim there.

## T62.3 — built

**The input direction (#405): a civil date plus a calendar, accepted wherever dates are accepted.**
`Intl` formats and does not parse, so `toGregorianCivil(target, {timeZone, calendar})` inverts it by
bounded search (`period.ts`): epoch-anchored estimate, ≤96 steps, re-anchored through the zone at
midday each step (DST-safe), sign-flip-after-±1-step ⇒ the day does not exist ⇒ `null` — refusal,
never a roll. `isPlausibleCivilDate` bounds hostile input before any search. Proven by a whole-year
property first (every day of Persian 1404–1405 and Gregorian 2026 round-trips; ≥730 checked,
asserted) and boundary/DST/nonexistent named cases — `civil-input.test.ts`, 15 tests.

**The list layer took the coordinator's option (b), structurally.** `defineListContract` gained
`calendarAwareDates` (values spread from `[...REPORT_CALENDARS]` at def sites); every definition
self-registers in `LIST_CONTRACT_REGISTRY`. `resolve(query, context?)`: an UNFLAGGED contract
refuses `dateCalendar` outright (400 `list.date_calendar_unsupported`); a flagged one without a
`ListDateContext` throws a programmer `Error` (fail loud, never fall back to reading Persian as
Gregorian); a valid request routes both bounds through `parseCivilBoundary` — date-only enforced
(`list.date_calendar_datetime`), nonexistent day refused (`list.civil_date_invalid`), To stays
exclusive. The context is built by `listDateContext()` in `report-settings.ts` (utils cannot import
services — injected, one zone read per request). **Wired surface: the transactions grid**
(`offline-payment.schemas.ts` + `payment-transaction-admin.service.ts`), schema advertising the
enum via `queryProperties`.

**The debt is a set, not a count** (`test/unit/list-date-calendar.test.ts`): the corpus is EXECUTED
— every `src/models` module mentioning `defineListContract(` is imported so definitions register —
then the wired set (`["PaymentTransaction"]`) and the 51-name unwired map are asserted exact, both
directions, with named-file + floor reach checks and a positive control. Follow-up filed: **#708**, DoD = the map reaches empty.

**The report window direction:** `RunReportInput.windowCalendar` — the calendar `from`/`to` are
WRITTEN in, deliberately separate from `calendar` (buckets) and never defaulted from the instance
setting (a bookmarked URL may not change meaning when a setting does). `resolveWindow` canonicalises
every supplied day to the Gregorian day it names via `suppliedDay` → downstream (bounds, cache key,
stored export request, echoed output) has ONE spelling, so `from=1405-01-01&windowCalendar=persian`
HITS THE SAME CACHE ENTRY as `from=2026-03-21` — equal figures for equal windows is unlosable, and
the integration test asserts `cache.cached === true` on the second spelling. Schema `from`/`to`
moved `format: "date"` → shape pattern + `maxLength: 10` (ajv's format is Gregorian-only and
refuses real Persian days like 1405-02-30 — the swap makes validation STRONGER for this
contract: it stops rejecting valid input, and existence is still refused, now in the declared
calendar via `suppliedDay` with `report.window_date_invalid` naming the parameter). The
`maxLength` is there because the input-bounds ratchet counts `format: "date"` as bounded and
cannot read a regex — the first FULL-suite run flagged the export body's two fields as new
unbounded inputs, two commits after the change, because no focused per-commit run had touched
`_conformance/` (§6's exact argument for the full gate). Fixed by STATING the bound in the
keyword the ratchet and the serializers read, not by exempting the fields.
Threaded through: run controller (`STANDARD_PARAMS`, `RunReportQuery`), export body schema +
`requestReportExport` (accept-time only — the stored replay request already holds canonical
Gregorian days, so the worker needs no calendar). Message keys ×5 added, en + fa.

**A pinned value changed, reported:** `list-query.test.ts` "has no way to reach a scope" pinned
`resolve.length === 1` → now `2`. The property it guards (no actor/grant/org reaches the contract)
is intact — the second parameter is a calendar interpreter; the pin still forces a third parameter
to argue past the comment. Considered defaulting the param to keep arity 1: rejected as dodging the
guard's instrument.

**Verified by execution, carried from the pause:** `report_schedules.day_of_month` has a DB CHECK
(1..28, `pg_constraint` read on a freshly migrated DB) and export schedules carry the same bound in
their API schema — so a stored MONTHLY day that exists in no Persian month is unrepresentable, and
`nextRunAfter` needs no clamp rule. The schedule-START path takes no civil date from callers
(checked absence, not assumed).

### Sabotage plan for T62.3's guards — predictions written BEFORE running (§4f)

- **S6** — make the Persian search CLAMP on sign flip (return the neighbouring day instead of
  `null`): predict five fail — `civil-input.test.ts` "Esfand 30 exists in a leap year (1403) and
  not in a common one (1404)" + "day 31 of a 30-day Persian month (Mehr) is refused";
  `report-window.test.ts` "refuses a day that does not exist in the declared calendar";
  `instance-calendar.test.ts` "a day that does not exist in the declared calendar is a 400…" + "the
  grid refuses a nonexistent civil day…". The Gregorian-branch tests stay green (separate roll
  detection); the list-query unit block stays green (fake context — stated so its green is not
  misread as converter coverage).
- **S7** — delete the unflagged-contract refusal in `resolve`: predict exactly one fails —
  `list-query.test.ts` "an unflagged contract REFUSES dateCalendar" (both assertions; the throw
  becomes a TypeError on `undefined.includes`, which `keyOf` reports as `null`).
- **S8** — delete the flagged-but-no-context programmer error: predict exactly one fails —
  `list-query.test.ts` "a flagged contract resolved without a context is a programmer error". The
  dateRanges loop then silently falls back to ISO parsing — 1405-01-01 read as Gregorian year 1405
  — which is #405 itself; this sabotage documents what the Error prevents.
- **S9** — make `suppliedDay` ignore `windowCalendar` (always Gregorian): predict six fail —
  `report-window.test.ts` "reads a Persian window…", "two spellings…", "refuses a day that does not
  exist…" (1404-12-30 is a fine Gregorian day), "accepts 1405-02-30 as Persian…";
  `instance-calendar.test.ts` "AC 5 — the same window…", "a day that does not exist…". "still
  refuses 30 February" and "defaults…" stay green.
- **S10** — drop the context argument at the transactions resolve site (the fail-loud claim in the
  service comment): predict exactly two fail, both by STATUS SHAPE — `instance-calendar.test.ts`
  grid tests answer 500 (programmer Error), not 200/400. Proves the forgotten-wire failure is loud,
  not a silent Gregorian read.
- **S11** (§4i, both directions of the debt map) — unflag `transactionListContract`: predict
  `list-date-calendar.test.ts` "the wired set is exact" AND "the unwired map is exact" both fail
  (PaymentTransaction crosses sets); `instance-calendar.test.ts` grid-bounds test fails (schema no
  longer admits `dateCalendar`; `additionalProperties: false` → 400 where 200 expected). The grid
  REFUSAL test may pass VACUOUSLY (400 expected, ajv 400 received) — it asserts the message names
  `createdFrom` and `persian`, which ajv's generic message should not; recorded as uncertain, will
  observe.

## T62.5 — built (three parts: renderer · lifecycle · endpoint)

**Vendoring:** `scripts/vendor/renderer.mjs` — Typst v0.15.1 (`a6d077d0…118c`, byte-identical to the
spike's binary) + Noto Naskh Arabic **v2.016** (`2b6a3f30…31ac`), both sha256 fail-closed, installed
under gitignored `vendor/`. **The font pin is deliberately not latest**: bisected v2.013–v2.021 in
this runtime — from v2.017 the notofonts build makes pdftotext print every dotted letter twice and
split words across lines (skeleton+dot glyphs both carrying the char in ToUnicode), which would
break AC 3 and text-copy from real invoices. Clean through v2.016; the script comment carries the
bisect. Licences: Typst Apache-2.0, Noto OFL-1.1 (DoD item).

**Neither the exit code nor AC 3 can see a missing glyph — measured, and the reason the coverage
gate is the ONLY thing watching that layer, not belt-and-braces:** (1) Typst drops an uncovered glyph
with exit 0 and NO diagnostic; (2) pdftotext reads ToUnicode, so extraction of a tofu PDF compares
EQUAL — AC 3 cannot see a missing glyph. Therefore the glyph guard is a pre-render **coverage gate**
(`font-coverage.ts` parses the vendored faces' cmaps, formats 4+12; refuses naming the first
uncovered char) plus **strict stderr** in `typst.ts` (a missing font family is an exit-0 warning —
measured — so ANY diagnostic fails the render). `--ignore-system-fonts`, `--root` at the scratch
dir, `--creation-timestamp` from the DOCUMENT's issuedAt (AC 1). Every dynamic value crosses into
Typst as a string literal (`typstString`); hostile `#import`/`#read` render as characters (proven by
extraction).

**Tests (24 green so far):** AC 1 byte-identical re-render · AC 3 extraction with boundary date
(۱ فروردین ۱۴۰۵), reversal probes, measured residues pinned where they occur (digit-space regex, `#`
bidi-reposition, stray hamza line) · language≠calendar twin renders (en+persian → "Farvardin 1,
1405"; en+gregory → "March 21, 2026") · AC 4 brand + logo + neutral · AC 6 60 lines: pages>1,
headers per page, grand total ×1, SKU count 60, footer total in fa digits · AC 2 structural
(`render-writes.test.ts`: no prisma/repository import can exist in the render dir; only allowed
external import is the message catalog) · escaping unit tests · coverage-parser unit tests.

### Sabotage plan for the font guards — predictions BEFORE running (§4f/§4k)

Two breaks that must go red DIFFERENTLY (coordinator's ruling: no-font proves vendoring is
load-bearing; wrong-font proves the coverage assertion itself):

- **F1 — delete both vendored ttfs:** `font-coverage.test.ts` dies at collection (the
  describe-level `new FontCoverage` throws ENOENT) — a whole-file error naming the missing
  Regular.ttf, plus its exists-assertion never runs; `render.test.ts` — all 8 rendering tests fail
  with the SAME ENOENT from the coverage constructor (the gate reads files before typst ever runs);
  the two toolchain-present tests stay green (binary untouched). Signature: **ENOENT**.
- **F2 — replace both ttfs with LiberationSerif (Latin-only, verified `covers(ف)=false` via the
  parser itself):** files exist, so nothing ENOENTs. `font-coverage.test.ts` "covers the Persian
  letters" fails on ف; "Latin and euro" and "does not claim" stay green. `render.test.ts` — the 8
  rendering tests fail with **UncoveredGlyphError naming a Persian character** (the fixtures all
  carry Persian values; even the en-locale renders keep Persian seller/buyer); the CJK test still
  rejects with UncoveredGlyphError (first assert green) but its `/山/` assert fails — the error
  names a Persian char instead. Signature: **UncoveredGlyphError**, before typst.

**F1/F2 results (run against the working tree of part 1, restores re-vendored and
`sha256sum -c` verified):** F1 ✅ exactly as predicted — 8 rendering tests ENOENT on
`NotoNaskhArabic-Regular.ttf`, `font-coverage.test.ts` dead at collection (0 tests, whole-file
error), toolchain tests green. F2 ⚠️ **10 failures against a prediction of 9** — the extra was
"does not claim scripts nothing vendored can draw", whose FOURTH assertion
(`firstUncovered("مبلغ ۱٬۲۹۰") === null`) needs real Naskh; the prediction remembered only its
negative asserts. Benign direction (the guard is more coupled to the font than written), recorded
as the miss it is. The signatures are distinct as required: F1 fails at the file layer (ENOENT),
F2 at the coverage layer (UncoveredGlyphError naming a Persian character, 15 occurrences, typst
never reached) — two guards, two reds, each for its own reason (§4k).

### T62.5 part 2 — lifecycle: rows, queue, storage, sweep

`legal_document_renders` (migration `20260905100001`, both DBs): a CACHE row keyed
`(document, locale, calendar)` — locale is the requester's, calendar is the INSTANCE's (T62.2),
never derived from each other. `render.service.ts` holds the whole DB side (the renderer dir stays
client-free): request = upsert + enqueue keyed on the row id (a PENDING row is re-enqueued on
re-request, so a lost enqueue can never strand it); run = claim `PENDING|FAILED→RUNNING` by
`updateMany` (the markTransferRunning idiom), render, `put` to MediaStorage at
`invoices/<doc>/<locale>-<calendar>.pdf`, READY with `pdfSha256` as the determinism receipt;
failure = FAILED + reason on the row + rethrow for the queue's retry (AC 7). Sweep rides the same
queue under job name `sweep` (transfer's shape), deletes **artefact then row** at 90 days — that
order is load-bearing, not arbitrary: a crash between the two leaves a row pointing at nothing,
which a re-render recovers; row-first would orphan an object nothing lists again — renders
re-create byte-identically, so deletion costs one re-render. Queue `invoice-render` registered in
queue-names, queues, worker.ts, and BOTH queue-mock entries; registries: scoped-tables
(`scoped("LegalDocument")`), personal-data (parent-link, classified with its CONTENT — the row has
no personal column but the artefact is the buyer's page), retention (`retained()` with the sweep
named as the owner, TransferJob's split). Model gates 145/145 green; lifecycle suite 6/6 (READY
receipt + idempotency, AC 1 same-sha re-render after row deletion, AC 2 full-row before/after
equality on documents+lines, AC 7 FAILED-with-reason + re-queue, unstranding, sweep two-sided).

**S12 (structural guard, predicted then run):** predicted the injected REAL import path
(`database/prisma.js`) would pass the FORBIDDEN scan and be caught only by the import allowlist —
confirmed exactly (one test red, the named scan green = a gap in the named guard). Closed the gap
(pattern + positive-control sample), re-sabotaged: BOTH tests red; restored, `sha256sum -c` OK,
clean green. **AC 2's behavioural probe is deliberately not sabotaged:** every column it watches is
DB-trigger-immutable (M40's raw-SQL tests, still green, are that trigger's sabotage); a probe
sabotage would require disabling the trigger. Its role is tripwire against a future trigger
relaxation, and the two verified layers under it are the import guard and the trigger itself.

### T62.5 part 3 — the customer download endpoint

`GET /me/orders/:id/documents/:documentId/pdf` (rate tier `30/10min` — first download renders,
repeats are cached reads, headroom for 202 re-polls). Service `getMyDocumentPdf` in
`order-invoice.service.ts` beside its siblings: the SAME order guard in the same order
(`order.not_found`), then the document looked up **inside the caller's own order's list** — so a
cross-customer documentId and a never-existed one are indistinguishable (`invoice.document_not_found`,
both keys already in en+fa; no new i18n). Locale via `resolveRequestLocale` (#685 idiom); render
requested + `waitForDocumentRender` (the `waitForTransferJob` shape: 3 s budget, 100 ms row polls) →
200 PDF (content-disposition from `documentNumber`) or **one 202 `{render:{id,status}}` for
"not finished, or failed"** (D42.2's contract — a FAILED state rides it because re-request re-queues).
Queue-down (AC 7's other half): `requestDocumentRender` now catches the enqueue failure, logs at
error level, returns `enqueueFailed` — the endpoint skips the pointless wait and answers the same
202; the PENDING row is durable and the next request re-enqueues (unstranding, already proven).

**Terminal render failure — the 🔔 decision, in writing: NO notification event.** Every worker in
this codebase surfaces failure as an error-level log + the row; the log stream is the ops alerting
surface, and the notification-event registry is M61's this round (§2b). Instead the worker's
`failed` handler now marks the log line `terminal` when the queue's 3 attempts are spent
("failed terminally; the row holds the reason" vs "the queue will retry"), the FAILED row keeps the
exact reason 90 days, and the customer path stays retryable (re-request re-queues). Recorded in
`render.service.ts`' header and the worker comment.

Endpoint tests (5, green): file bytes+headers; **AC 5 as an EQUALITY** (cross-customer vs
never-existed refusals compared to each other — plus refused requests queue nothing); 401; queue-down
202; slow-render 202 with the enqueue receipt. Field note: before the URL prefix was corrected
(`/orders` → `/me/orders`), the AC 5 test PASSED against the unregistered route — 404 == 404,
vacuously. The happy-path and 401 tests are the positive controls that caught it; an equality-of-
refusals test is meaningless without a neighbour that proves the route answers at all.

**Sabotage predictions (written before running, §4f):**

- **S13 — unscope the document lookup** (swap the in-order `find` for a direct by-id read; the
  realistic "optimise the list away" regression). Predict: exactly ONE test fails — AC 5, first
  assert `crossCustomer.statusCode toBe(404)` receiving **202** (the stranger's document is found,
  render queued, no worker → inline wait → 202). `neverExisted` still 404s; `crossOrder` guard
  unaffected; happy path/401/queue-down/slow-render all stay green.
- **S14 — drop the enqueue try/catch** (rethrow, pre-part-3 behaviour). Predict: exactly ONE test
  fails — queue-down, `statusCode toBe(202)` receiving **500**. Distinct signature from S13 (§4k:
  different test, different wrong code). Integration lifecycle suite unaffected (its add mock never
  rejects).

**S13 result:** ✅ exactly as predicted — 1 test failed (AC 5), first assert, line 146, received
**202** ≠ 404; other four green. **The restore then went wrong in a new way:** part 3 was
uncommitted, so `git checkout --` restored the last COMMIT and silently deleted the whole new
function along with the sabotage. `sha256sum -c` against the pre-sabotage hash is what caught it
(FAILED); re-applied from context, hash then OK. The restore idiom's unstated precondition is that
the code under sabotage is COMMITTED — on uncommitted work the hash check is not a belt-and-braces
nicety, it is the only guard. S14 therefore runs against the part-3 commit, not before it.

**S14 result:** ✅ exactly as predicted — 1 test failed (queue-down), `statusCode` received
**500** ≠ 202; the other four endpoint tests and the 6 lifecycle tests all green. Distinct
signature from S13 (different test, different wrong code — §4k). Run against commit cc467dc1;
restore by `git checkout --`, `sha256sum -c` OK, suite re-run green.

## The rebase meets #688 — a rule one lane added while this one wrote what it forbids

R7-A's `organization-scope-parent-reads.test.ts` (#688, 10c22613) landed while T62.5 was being
built — the parallel-programme's documented collision shape, invisible in a diff. Post-rebase it
named four reads in `render.service.ts`. Disposition, per the gate's own three forms:

- `toRenderable`'s reversed-document lookup — **fixed structurally (form 2)**: the credit note and
  the invoice it reverses always share an order, so the read now addresses
  `{ id, orderId: document.orderId }` and encodes the invariant instead of reaching by bare id.
- `runDocumentRender` + `sweepExpiredRenders` — **DELIBERATELY_UNNARROWED, category 3** (worker
  jobs and sweeps): the render-row id is queue payload created after the ownership check, and the
  retention sweep is bounded by each row's own clock — narrowing either to one organisation would
  silently strand every other's work.
- `findRenderById` — **category 5** (caller-bound bare id): the inline-wait re-read of a row the
  same request created after `getMyDocumentPdf` resolved order → document ownership; the 202 body
  exposes the id but no endpoint accepts one back.

## T62.2 — analysis notes that survive only as pointers

The ten-literal enumeration (breakdown said six; code won) is on `main` as 4d1bca0b; the final
disposition table is in the T62.2 section above; the live widget/API divergence root cause
(`query.period ?? UTC_GREGORIAN` in `tax-report.service.ts` vs a widget passing no period) is now a
comment at that site. One design here was DISCARDED en route: a `reports_calendar`→
`instance_calendar` defer chain — dead on arrival because the seeded `reports_calendar` row holds a
valid value, so the chain never falls through (looks-overridable-but-is-not). The shipped design
SUPERSEDES the key by migration instead; rationale lives in `report-settings.ts`' header.

---

## Toolchain wiring — CI and the runtime image (the coordinator's ruling, applied)

`test_job` gains a `before_script` on EVERY shard (the suite is divided by file, so renderer tests
can land on any of them): `apt-get install -y poppler-utils unzip` + `node scripts/vendor/renderer.mjs`
— plain `node`, deliberately not an npm script, so the gate-definition drift test reads it as setup
rather than a missing gate command. `vendor/` is cached keyed on the vendor script's own content
hash (`cache.key.files`); the script re-verifies sha256 even on a cache hit, so a poisoned cache
fails the job — the cache only ever saves the download. The RUNTIME image gets the same toolchain
(`Dockerfile`: +curl/xz-utils/unzip on the slim base, `RUN node scripts/vendor/renderer.mjs`,
`vendor/` added to `.dockerignore` so the image always rebuilds from pins) because the worker
renders in production — without it every render job fails closed. pdftotext is NOT in the runtime
image: extraction is the test suite's instrument, not the renderer's. The CI half's proof is the
MR pipeline itself — it cannot be run locally; the script's own fail-closed behaviour (F1: missing
font = suite red at collection) is already sabotage-verified.

## Running log

| commit   | what                                                                                                                                                |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| dde9563e | T62.5a spike run and recorded; verdict Typst, reported to the coordinator                                                                           |
| 3b0528ef | Spike table reframed as a tie (ruling 1); coordinator's four rulings recorded; T62.2 analysis + design written down; **paused on the owner's hold** |
| 72708078 | T62.2 — instance calendar: setting supersede + migration, resolution chain, cadence, guards; S1–S5 amended in                                       |
| 0ab81b09 | T62.3 — civil-date input: converter, list-contract calendar, report window, debt map; S6–S11 amended in                                             |
| a2f7e2c6 | T62.5 pt 1 — vendor script (Typst 0.15.1 + Naskh v2.016 pinned), pure renderer, F1/F2 verified                                                      |
| 83db2a0d | T62.5 pt 2 — render rows/queue/worker/storage/sweep, 3 registries, lifecycle 6/6, S12 gap found+closed                                              |
| ca0e48fd | T62.5 pt 3 — download endpoint, AC 5 equality + AC 7 both halves, terminal decision, SKIPPED 158–164, S13+S14 verified, collection regen            |
| 1d6c9784 | bounds-ratchet fix (`maxLength` beside the window patterns) — found by the FULL gate (§6); ten-command gate GREEN pre-rebase                        |
| 61dd9d4d | #688 (landed with R7-A) meets the render lifecycle — one read narrowed through the shared order, three argued in `DELIBERATELY_UNNARROWED`          |
| a230444b | toolchain wiring: CI `before_script` on every shard + `vendor/` cache; runtime image rebuilds from pins; **Closes #316**                            |
| (this)   | MR prep — report tail finalized; **Closes #405**                                                                                                    |

Shas through `ca0e48fd` are those commits' pre-rebase identities: on 2026-09-05 the branch was
rebased onto `d00578a5` and two stale, foreign doc commits (the coordinator's, absorbed at branch
time from unpushed local `main`) were dropped on the coordinator's instruction — the narrative maps
one-to-one onto the branch's current commits.

**Done:** worktree provisioned (qc_r7b / qc_r7b_test, Redis 6387, isolation self-test green) ·
#405 + #316 claimed `status::in-progress` · T62.5a · T62.2 (S1–S5 verified) · T62.3 built, suites
green (unit 56 + 15 + 6 + meta 5; integration 10; report/transactions sweep 25 files / 211 tests).
**Gate:** receipts are posted as MR notes, dated and naming the sha — a document cannot contain
the result of a run over itself. The first note carries the pre-push `npm run gate` of the pushed
tree.
**State:** rebased clean onto `main` (`d00578a5` base; only this lane's commits remain, verified
both by `git log origin/main..HEAD` and by the doc files being absent from the branch diff) ·
toolchain wired into CI and the runtime image · gate green on the pushed tree (first MR note) ·
**the merge is the owner's** — this MR waits for him. Known latent red #709 (`attachments.test.ts`
AC 3, a `SET LOCAL` outside any transaction): not this branch's file — if the MR pipeline fails
exactly there, it is #709, bounded and filed, not this branch's work.
**Bundle ids:** M62a spent ZERO of T30.160–164 — the endpoint joined the existing T30.92 (its
sibling's bundle, M56's precedent). SKIPPED now records 158/159 (M57's tail, coordinator's wording)
and 160–164 (mine).
**Pinned counts changed:** `resolve.length` pin 1 → 2 in `list-query.test.ts` (see T62.3 section).
**Registries touched (T62.3):** i18n catalogues en+fa (`common.ts` ×4 keys, `report.ts` ×1) —
parity suite green; new `LIST_CONTRACT_REGISTRY` (data for the meta-test, not runtime); no bundle
ids spent (T30.160–164 intact); no new migration (20260905100001+ unspent).
**Guards sabotage-verified (T62.2):** S1–S5 all run against the T62.2 commit as first written
(02d928c1; results amended in, making it 72708078), restores verified by `sha256sum -c`. S1 ✅
exactly the 2 predicted assertions, both naming `series.ts`. S2 ✅ exactly the 1 predicted
(named-corpus, `corpus lost services/dashboard/range.ts`; the >400 floor survived at 1508 files —
why the names exist). S3 ✅ exactly the 1 predicted (the positive control; the tree scan stayed
green on the broken regex, which is the silence the control exists to break). S4 ⚠️ **5 failures
against a prediction of 4** — the extra was "a schedule's own calendar override outranks the
instance's", which also drives a Persian MONTHLY boundary through the same `fires()` read; the
prediction walked the instance-resolution path and forgot the override path exercises the identical
mechanism. All five carried the exact predicted wrong instant (2026-04-01T03:30Z for
2026-03-21T03:30Z), every green test is Gregorian or calendar-invariant — wider coupling than
written, each failure through the mechanism under test (§4f's benign direction, recorded as the
miss it is). S5 ✅ exactly the 1 predicted (AC 1 alone; AC 4 stayed green because UTC-Gregorian IS
its expected answer — stated in advance so that green is not misread as coverage).
**Guards sabotage-verified (T62.3):** S6–S11 run against the T62.3 commit as first written
(16bb3510; results amended in), every restore `sha256sum -c` verified. S6 ⚠️ **1 failure against a
prediction of 5** — the sign-flip refusal only reaches searches whose estimate has converged to ±1
(Mehr 31); for Esfand 30 of a common year the weighted estimate oscillates ±6 forever and the null
comes from the 96-iteration CAP, a second refusal path the prediction did not model. **S6b added in
response** — clamp at exhaustion instead of null: exactly the remaining 4 predicted tests failed,
so the two paths together carry all five, each its own share; the code comment at the flip now
names both. S7 ✅ exactly the 1 predicted. S8 ✅ exactly the 1 predicted (and the fallback the Error
prevents — 1405-01-01 silently read as Gregorian year 1405 — is #405 itself). S9 ✅ exactly the 6
predicted; both predicted-greens stayed green. S10 ✅ exactly the 2 predicted, both by status shape
(500, `expected 500 to be 200` in the log) — the forgotten wire is loud, not a silent Gregorian
read. S11 ✅ 4 failures: the 3 certain predictions, plus the one recorded as "may pass vacuously"
FAILED — its message-content assertions (`createdFrom`, `persian`) reject ajv's generic 400, so the
refusal test is not vacuous under an unflag.
**Coordinator (2026-09-04, bundle ids):** when T62.5 claims T30.160–164, also add
`SKIPPED_BY_BLOCK_ALLOCATION` entries **158 + 159** (M57's unused tail — M61 found the hole, drops
its own copy on rebase since M62a lands first); do NOT reserve 165–169 (contiguity checks upward);
expect a trivial `bundle-map.ts` append conflict with M61; if my block ends part-used, name the
unused tail at the time. T62.3 ruling unchanged; push still held.
**Migration used:** `20260905100000` (first of block 20260905100000–20260905109999).
