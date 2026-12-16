# Milestone M62a — Locale Readiness (task breakdown)

**Status:** ✅ **APPROVED by the owner, 2026-09-04.** Ready to dispatch. No feature code written yet.
**Round:** post-M42 programme, round C. **Split from M62 on 2026-09-04** — see the note below.
**Sibling:** `docs/milestones/M62b-instance-readiness.md`.
**Standing rules:** `docs/milestones/lane-contract.md`.

---

## Why this is its own milestone

M62 — White-label & Locale Readiness was scoped as _"what a second instance needs before it can be
sold"_ and came out **XL**. Reading it back, its eight tasks divide cleanly and the two halves share
nothing but the phrase "white-label":

- **M62a, this one — locale readiness.** Does the product speak the instance's calendar, in both
  directions, and can it hand a customer a document that reads correctly in their script? Three
  tasks, one subject, one set of tests, one kind of expertise.
- **M62b — instance readiness.** Overrides, a second payment gateway, demo data, an onboarding
  tour, a buyer's download library. Five tasks that have nothing to do with each other except that
  a second customer asks for all of them.

Split approved by the owner on 2026-09-04. Task ids are **unchanged** — `T62.2`, `T62.3`, `T62.5` —
so every existing reference, in the issues and in the sibling document, still resolves.

---

## Recap

**From:** the Persian calendar exists and works — for reports, and only for reports. **Ten** call
sites pass `calendar: "gregory"` as a literal, so an instance that has chosen Persian gets
it on one surface and not the others. Nothing converts a civil date back into an instant, so a
Persian date cannot be entered anywhere. And a customer's invoice is a stored `LegalDocument` with
no renderer.

**To:** one instance calendar honoured everywhere it is meant to be, an input contract that accepts
a civil date without guessing, and an invoice that renders correctly in a right-to-left script.

**Effort:** L — 3 tasks: 1 M · 2 L.

**Depends on:** M43 / #534 (`period.ts`, `ReportCalendar`, `civilDate` — the mechanism this reuses),
M40 (`LegalDocument`), M47 (`Redirect`, indirectly).

---

## Entry criteria

- [ ] Worktree provisioned; database and Redis allocated; harness green and naming this lane's
      database.
- [ ] Rebased onto `origin/main`; `prisma generate` + `migrate deploy` re-run.
- [ ] **T62.5a's spike has been run and its result recorded** (see D62.5). It is the first thing this
      lane does and it decides the renderer.
- [x] Owner approval of this breakdown — **given 2026-09-04**.

---

## Exit criteria (the milestone DoD)

1. Every task's ACs covered by tests; every new guard verified against broken code, the break
   recorded in `docs/mr/<branch>.md`.
2. The **ten-command gate** green locally, each command unpiped with its own exit code read.
3. 🔴 **An unconfigured instance is byte-identical to today.** The default stays `gregory`, and every
   figure, key and boundary an existing instance produces is unchanged. Asserted, not assumed — this
   is the milestone most able to move an existing shop's numbers by accident.
4. 🔴 **Language is not calendar.** Nothing in this milestone derives a calendar from a UI locale. A
   structural note and a test, because it is the mistake a reviewer will propose.
5. Every date test in this milestone uses a **boundary** date. A test written mid-month passes
   against an implementation that ignores the calendar entirely.
6. `en` and `fa` catalogues carry every new message key; every new endpoint declares a rate-limit
   tier; every pinned count moved is reported with its old and new value.

---

## Research consulted before deciding

| finding                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | what it changed here                                                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Store the instant in UTC and convert at the edge — but that advice is about rendering an instant, not about grouping by period.** Node 24 ships **full ICU**; `Intl.DateTimeFormat` with `-u-ca-persian` formats the Persian calendar with no dependency. Verified in this runtime: `fa-IR` → `۱۴۰۵/۶/۱۳`, `en-US-u-ca-persian` → `Shahrivar 13, 1405 AP`, `Intl.supportedValuesOf('calendar')` includes `persian`. ([MDN](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Intl/DateTimeFormat/DateTimeFormat))                                                                                                                                                                              | **D62.2.** No calendar dependency for the OUT direction. `src/services/reports/period.ts` already made this argument in its own header and built it.                         |
| **`Intl` formats; it does not parse.** There is no standard way to turn `۱۴۰۵/۰۶/۱۳` back into an instant, which is why `jalaali-js` and friends exist. ([jalaali-js](https://www.npmjs.com/package/jalaali-js))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | **D62.3.** The IN direction is a real, separate task with a real dependency decision. The asymmetry is the whole difficulty of #405 and it is invisible from the issue text. |
| **PDF engines do not implement the BiDi algorithm or Arabic contextual shaping; browsers do.** PDFKit needs `bidi-js`-style reordering plus a shaper plus an Arabic font; headless Chromium gets it from the platform. ([Nutrient](https://www.nutrient.io/blog/top-js-pdf-libraries/), [Joyfill](https://joyfill.io/blog/integrating-pdf-generation-into-node-js-backends-tips-gotchas))                                                                                                                                                                                                                                                                                                                                       | **D62.5**, and the reason the renderer is decided by a measurement rather than an argument.                                                                                  |
| **The cost of each renderer, measured by others.** Puppeteer + Chromium is ~950 MB as an image (~300 MB of it Chromium; ~500–650 MB on Alpine), **200–400 MB of memory per render**, 2–5 s cold and 0.8–2 s warm, plus a standing Chromium-CVE patching obligation. `chrome-headless-shell` trims it meaningfully. **Typst** is a **~15 MB** binary at **15–30 MB per render** and 8–15× faster, with RTL and bidi available through community packages (`auto-bidi`, `bidi-flow`) rather than in core. ([pdf4.dev](https://pdf4.dev/blog/chrome-headless-shell-vs-puppeteer-chromium-pdf), [typsetter.dev](https://typsetter.dev/blog/typst-vs-html-to-pdf), [Typst auto-bidi](https://typst.app/universe/package/auto-bidi/)) | **D62.5.** The gap is large enough that it is worth half a day to find out whether the cheap option is correct, rather than assuming it is not.                              |

---

## What is already true, and changes the shape of this milestone

### 🟢 The Persian calendar is already implemented — for reports, and only for reports

`src/services/reports/period.ts` declares `ReportCalendar = "gregory" | "persian"`, threads a
`calendar` through `PeriodOptions`, and its header already contains the argument #405 would
otherwise have to make:

> _"Farvardin 1 falls around 21 March, so a Persian month straddles two Gregorian months and the
> totals genuinely differ — they are not the same numbers with different labels. Please do not
> 'simplify' this into a formatting concern."_

`reports_calendar` is a real setting (`src/services/settings/report-settings.ts:26`). **So #405 is
not "add Jalali". It is "stop pinning the rest of the product to Gregorian, and add the input
direction."** And the pinning is literal:

| call site                                  | sites               |
| ------------------------------------------ | ------------------- |
| `src/services/dashboard/range.ts`          | 34, 40, 60, 74, 96  |
| `src/services/reports/schedule-cadence.ts` | 75, 84, 140         |
| `src/services/reports/series.ts`           | 47                  |
| `src/services/reports/period.ts`           | 128 (`civilDayKey`) |
| **total**                                  | **10**              |

> ⚠️ **Corrected 2026-09-04 — this said six, and six was wrong.** The M62a lane counted the tree and
> found **ten**; re-counted independently here by executing the search rather than reading the number
> back out of this document, which is how it was wrong in the first place. The three the original
> table missed are `range.ts:74`, `range.ts:96` and `period.ts:128`. Five further occurrences live in
> `series.test.ts` and `period.test.ts` and are **fixtures, not pinned call sites** — the disposition
> table covers the ten production sites only. (Lane contract §4: never read a number out of prose,
> including prose in this repository. Execute the thing.)

**The dashboard's "this month" and the report of the same month can already disagree** on a Persian
instance — same data, two calendars, no error. That is a live inconsistency, not a missing feature.

---

## D62.5 — the invoice renderer is decided by a measurement, not by an argument (Q62.2, answered)

The owner asked how hard this is and what it costs. Both halves of the answer are in the research
table, and they point in opposite directions: headless Chromium is **certainly correct** for Persian
and **expensive**; Typst is **an order of magnitude cheaper** on every axis and its bidi support
lives in community packages rather than in core.

**So do not decide it by argument. T62.5a is a half-day spike, and it is not throwaway work — it is
T62.5 AC 3, run first.**

Render one **real** Persian invoice in both — Persian labels, Latin SKUs, Western and Persian-Indic
digits, a currency symbol, and a right-to-left table whose numeric column must stay left-to-right —
then **extract the text back out of each PDF and compare it with the source**. That is the test AC 3
requires anyway, and it answers the only question that matters: does the cheap option get Persian
shaping, joining and bidirectional ordering right on the hardest content this product produces?

- **If Typst passes:** take it. ~15 MB instead of ~300 MB, 15–30 MB per render instead of 200–400,
  and no standing Chromium-CVE obligation.
- **If it does not:** `chrome-headless-shell` **in the worker image, never the API image**.
  Generation is queued work anyway (T62.5 AC 7), so the isolation costs nothing extra.

**Record the extracted text from both, in the merge request.** A screenshot is not evidence: a PDF
that looks right and carries reversed logical text is exactly the failure this spike exists to catch.

The rest of T62.5 — determinism, branding, pagination, access control — is ordinary work of
**medium** difficulty. It is rated L because of AC 3 and the deployment decision, not because the
rendering is hard.

---

## Task dependency order

```
T62.5a  the renderer spike (D62.5)  ── FIRST; half a day, and it is AC 3 run early
T62.2   one instance calendar        ──> T62.3  the input direction
                                     └─> T62.5  the invoice (needs a Persian-calendar date on the page)
```

**Effort roll-up:** T62.2 M · T62.3 L · T62.5 L (of which T62.5a is S).

---

### T62.2 — One instance calendar, and the sites that pin Gregorian (#405, out direction) `effort:M` · deps: none

**Goal / why:** the mechanism exists and works. What is missing is that it is a _reports_ setting
consulted by _reports_, while five other call sites hardcode the Gregorian answer — so an instance
that chose the Persian calendar gets it in one surface and not the others.

**Personas:** 🌍 i18n · 🎨 Product · 🏷️ White-label

**Current state:** see "What is already true" above. `civilDate` and `periodKey` are the vocabulary;
`reports_calendar` is the setting; **ten** call sites pass a literal — see the corrected table above.

**Target state:** an **instance calendar** setting that `reports_calendar` either becomes or defers
to, and every call site resolving it — **each with a recorded disposition**, because some of these
sites may be genuinely Gregorian by requirement and that must be a decision rather than a leftover.

**Sub-tasks:**

- [ ] The instance-wide setting, and its relationship to `reports_calendar` (supersede, or default).
- [ ] A disposition table: for each of the **ten** pinned sites, resolve / keep-Gregorian-because-X.
- [ ] The dashboard's day keys and window boundaries.
- [ ] The schedule cadence — "the 1st of the month" is a user-facing promise and must mean the same
      month the user sees.
- [ ] A structural test forbidding a **new** literal `calendar: "gregory"` outside the resolver.

**Acceptance Criteria:**

1. **Given** a Persian instance, **then** the dashboard's "this month" and the report's Persian month
   name the **same window** — asserted on the boundary instant (a date in late March, where the two
   calendars disagree), not on a mid-month date where any implementation passes.
2. **Given** each of the **ten** pinned call sites, **then** it either resolves the setting or
   carries a comment naming the requirement that keeps it Gregorian. The count is an AC in itself:
   the disposition table has ten rows, and the structural test of AC 3 is what keeps it ten.
3. **Given** a new `calendar: "gregory"` literal outside the resolver, **then** a structural test
   fails naming the file. Sabotage-verified.
4. **Given** an unconfigured instance, **then** every figure is byte-identical to today's — the
   default is `gregory` and nothing shifts by surprise, exactly as
   `DEFAULT_REPORT_TIME_ZONE`'s comment already reasons about the timezone.
5. **Given** a monthly report schedule on a Persian instance, **then** it fires on the Persian month
   boundary and its stated next-run agrees with what it does.
6. **Given** the setting, **then** it is classified in `setting-overrides.ts` — and whether a tenant
   may choose their own calendar is answered, not left implicit. (Depends on T62.1's decision; if
   T62.1 has not landed, state the intended classification.)

**Definition of Done:**

- [ ] All ACs verified; AC 1 asserted on a boundary date
- [ ] AC 2's disposition table in the merge request, one row per call site
- [ ] AC 3 sabotage-verified
- [ ] Green gate; no AI trace

**Test notes:** every date in these tests must be near a calendar boundary. A test written on 15 June
passes against an implementation that ignores the calendar entirely.

**Risks / edge cases:** AC 4 is the one that protects every existing instance. The temptation is to
make Persian the default for a Persian-language instance; **language is not calendar**, and conflating
them changes an Italian shop's figures because someone set `fa` as an admin's UI locale.

---

### T62.3 — The input direction: accepting a civil date (#405, in) `effort:L` · deps: T62.2

**Goal / why:** `Intl` formats and does not parse. Every filter, every report window, every scheduled
date an operator types on a Persian instance arrives as a Persian civil date and there is nothing to
turn it into an instant. This is the half of #405 that the issue's one line does not reveal, and it
is where a wrong answer silently moves money between periods.

**Personas:** 🌍 i18n · 🌐 API · 🔒 Security

**Current state:** the API accepts ISO instants. `zonedTimeToUtc` exists in `period.ts` for the
reverse of `civilDate`.

**Target state:** an explicit, narrow input contract — a request may send an **instant** (unchanged,
always accepted) or a **civil date plus a calendar**, and the server converts. Never a bare
ambiguous string.

**Sub-tasks:**

- [ ] Decide the conversion mechanism: arithmetic against `Intl` (search for the instant whose civil
      date matches — `series.ts:124` already does a shape of this) versus a dependency.
- [ ] One conversion function, used by every surface.
- [ ] The list-contract date range, the report window, the schedule start.
- [ ] Round-trip property tests.

**Acceptance Criteria:**

1. **Given** a civil date in the Persian calendar and a timezone, **then** it converts to the instant
   that begins that day in that zone, verified for a year of dates by round-tripping
   `civilDate(convert(d)) === d`.
2. **Given** a date near the Persian new year and near a DST transition, **then** the conversion is
   correct — the two cases where every naive implementation fails.
3. **Given** a bare date string with no calendar, **then** it is interpreted as Gregorian and the
   contract says so; **or** it is refused. Whichever is chosen is documented and tested; what is
   forbidden is guessing from the request's locale.
4. **Given** a civil date that does not exist (Esfand 30 in a common year), **then** it is refused with
   a message naming the field, not silently rolled forward.
5. **Given** the same window expressed in both calendars, **then** the report returns identical
   figures — the calendar changes the _label_ of the window a client asked for, never the arithmetic
   of a window it specified in instants.
6. 🔒 **Given** a hostile value (year 999999, a negative month), **then** it is bounded and refused
   before it reaches any loop that searches for a matching instant.

**Definition of Done:**

- [ ] All ACs verified; AC 1 as a property test over a full year, both calendars
- [ ] AC 2's two cases named explicitly in the test titles
- [ ] If a dependency is added, its licence, size and maintenance state recorded in the merge request
- [ ] Green gate; no AI trace

**Risks / edge cases:** a search-for-the-matching-instant implementation must be bounded (AC 6) or a
crafted date is a CPU denial of service. Esfand 30 exists in a leap year and not otherwise, and every
"just add days" implementation gets it wrong.

---

### T62.5 — The invoice a customer can actually hold (#316) `effort:L` · deps: Q62.2, T62.2

**Goal / why:** the stored `LegalDocument` is data. A buyer wants a branded page. The issue's own
constraint is the important one: **rendering must never be able to alter a stored document.**

**Personas:** 🎨 Product · 💳 Finance · 🌍 i18n

**Current state:** `LegalDocument` exists (M40). No PDF library, no template engine and no headless
browser is in `package.json`.

**Target state:** a renderer that takes a stored document and produces a PDF; the document is the
source of truth and the renderer is a pure projection of it.

**Sub-tasks:**

- [ ] The renderer, per Q62.2's answer.
- [ ] Branding from the instance's own identity (`site-identity.ts`), not a constant.
- [ ] Localisation: the buyer's locale, and the instance's calendar (T62.2).
- [ ] Generation off the request path, on the existing queue machinery.
- [ ] Storage and retention of the rendered artefact.

**Acceptance Criteria:**

1. **Given** a stored document, **then** rendering it twice produces the same PDF — deterministic, so
   a re-render is never a different invoice.
2. 🔒 **Given** the renderer, **then** it performs **no writes** to `LegalDocument` — asserted
   structurally, because the whole justification for a separate renderer is that it cannot.
3. **Given** a Persian instance, **then** the invoice renders right-to-left with correctly shaped and
   joined Persian text and Persian-calendar dates — asserted by extracting the text back out of the
   PDF and comparing, not by eyeballing a fixture.
4. **Given** an instance's branding, **then** it appears; given none, a neutral default renders and
   nothing crashes.
5. **Given** a document for another customer's order, **then** the download is refused and does not
   disclose existence.
6. **Given** a large invoice (many lines), **then** pagination is correct and totals appear once.
7. **Given** the renderer unavailable, **then** the failure is visible to ops and the customer sees a
   retryable state, not a broken file.

**Definition of Done:**

- [ ] All ACs verified; **AC 3 by text extraction**, because a PDF that looks right in a screenshot
      and carries reversed logical text is the exact failure this AC exists for
- [ ] AC 2 asserted structurally
- [ ] The dependency's licence, image-size cost and CVE-update story recorded
- [ ] Green gate; no AI trace

**Risks / edge cases:** headless Chromium adds several hundred megabytes to the runtime image and a
recurring CVE surface; a PDF library avoids that and buys a BiDi and shaping problem instead — see
the research table. **This is Q62.2 and it is the owner's call**, because it is a deployment cost
against a correctness risk.

---

---

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-62a.1 — A locale/calendar pair as one instance profile.** T62.2 deliberately keeps language
  and calendar separate. A profile that sets both together, with the coupling explicit, would stop
  the two drifting apart by accident. · effort S
- **IDEA-62a.2 — Hijri and other calendars.** `ReportCalendar` is a closed two-value union today.
  Whether it opens is a decision with a testing cost attached to every date test in the suite.
  · effort S
- **IDEA-62a.3 — Per-organisation branding on the invoice.** T62.5 pulls branding from
  `site-identity.ts`, which is instance-wide. A tenant with its own logo on its own invoice is the
  next request, and it depends on M62b's overlay work. · effort M

---

## Risks & open questions

1. ✅ **Q62.2 answered — by measurement, per D62.5.** The spike runs first and decides.
2. 🔴 **Exit criterion 3 protects every existing instance.** The temptation is to make Persian the
   default for a Persian-language instance. **Language is not calendar**, and conflating them changes
   an Italian shop's reported figures because somebody set `fa` as an admin's interface language.
3. 🟡 **T62.3 can be a denial of service if it is implemented as a search.** `series.ts:124` already
   uses a search-for-the-matching-instant shape; bounded, that is fine, and unbounded a crafted date
   burns a CPU. T62.3 AC 6 is not optional.
4. 🟡 **Esfand 30 exists in a leap year and not otherwise.** Every "just add days" implementation is
   wrong about it, and it is the input a hostile or careless client sends first.
5. **If Typst wins the spike, its bidi support is a community package.** That is a maintenance
   dependency on somebody else's side project, and the merge request must say so — with the fallback
   being the Chromium path, which stays documented rather than deleted.
