# Milestone M25 — Foundation & Skills + Response Contract (task breakdown)

> **STATUS: ✅ DONE** — all 7 tasks built (T25.1–T25.7). Backend on branch `feat/response-contract-i18n`;
> 12 admin-panel skills (T25.3) on the admin repo's `chore/agent-skills`. Response contract shipped,
> 306-endpoint inventory + dependency graph generated, autocannon perf harness in place, and a
> green 5-endpoint auth pilot (21 tests) ratifying the per-endpoint template + matrix columns.

> Phase 0 of the approved M25–M32 program (see memory `i18n-qa-admin-program`). This milestone
> builds the **tools and the contract** the rest of the program stands on — it does **not** ship
> user features. Everything here is consumed by M27 (i18n), M30 (endpoint QA + perf) and M31+
> (admin panel).

## Recap — goal (from → to)

- **From:** 439 hardcoded error strings across 94 files; error shape `{ error: { code, message, fields? } }`
  with codes present but coarse; no endpoint inventory; no dependency graph; no real perf harness;
  no authored skills for the response-contract / endpoint-testing / perf / i18n disciplines or for
  the admin-panel repo.
- **To:** a **standardized, localization-ready response contract** (`{ error: { code, message, details? } }`,
  stable machine codes + a message-catalog **seam** with the English baseline in place for M27 to
  localize); an **auto-generated endpoint inventory** matrix + a machine-readable **dependency graph**;
  a **real performance harness** (autocannon) writing p50/p95/p99; **authored skills** (4 backend +
  12 admin-repo); and a **5-endpoint auth pilot** proving the whole per-endpoint unit-of-work.
- **Effort:** ~6–9 days. **Deps:** M24 done (main is green at `ab6e4cb`).

## Entry criteria

- `main` green (1329 tests). Node 22 (`source ~/.nvm/nvm.sh && nvm use 22`).
- Owner has resolved the **three open decisions** below (envelope wrapper, test-tree location, perf tool).

## Exit criteria (Milestone DoD, expanded)

- [ ] Response contract standardized and documented; OpenAPI `ErrorResponse` component matches; all
      existing tests updated and green; message-catalog seam in place with `en` baseline; **no new
      hardcoded user-facing string bypasses the catalog seam** going forward (lint/review rule noted).
- [ ] `npm run gen:inventory` produces `docs/endpoints/INVENTORY.md` + `docs/endpoints/endpoints.graph.yaml`
      from the live OpenAPI spec, deterministically (stable ordering), covering **every** route.
- [ ] `npm run perf:bench <id>` runs autocannon against a booted app with realistic seed and writes
      `docs/endpoints/perf/<id>.json` (p50/p95/p99 + meta).
- [ ] 4 backend skills authored under `.claude/skills/` (committed) + 12 admin-repo skills authored
      into `.claude/skills/` of the first client's admin repository (committed in that repo).
- [ ] Pilot: 5 auth endpoints have scenario docs, foldered tests, filled matrix rows (incl. measured p95),
      and the per-endpoint template + matrix columns are ratified.
- [ ] Green gate: lint · typecheck · build · `npm test` · `format:check`. No AI trace.

## Task dependency order

```
T25.1 (response contract) ──┬─▶ T25.6 (auth pilot) ─▶ T25.7 (close-out)
T25.2 (backend skills) ─────┤
T25.4 (inventory + graph) ──┤
T25.5 (perf harness) ───────┘
T25.3 (admin-repo skills) ── independent (parallel any time)
```

## Effort roll-up

| Task  | Title                                                                          | Effort |
| ----- | ------------------------------------------------------------------------------ | ------ |
| T25.1 | Response contract: envelope + code registry + catalog seam (en)                | L      |
| T25.2 | Backend skills (response-contract, endpoint-testing, performance-budget, i18n) | M      |
| T25.3 | Admin-repo skills (12)                                                         | L      |
| T25.4 | OpenAPI inventory generator + matrix + dependency graph                        | M      |
| T25.5 | Performance harness (autocannon) + budget config                               | M      |
| T25.6 | Pilot — 5 auth endpoints end-to-end                                            | L      |
| T25.7 | M25 close-out (docs/MCP/memory + gate)                                         | S      |

---

### T25.1 — Response contract: standard envelope + code registry + message-catalog seam `effort:L` · deps: none

**Goal / why:** Lock the one response shape and the stable error-code taxonomy every endpoint returns,
and introduce the **seam** where M27 will inject localized messages — without which i18n and the
endpoint-QA matrix would be built on shifting sand.
**Personas:** 🏗 Architect · 🔒 Security · 🧪 Testing · 📦 API-consumer · ⚡ Performance (negligible).
**Current state:** `src/utils/app-error.ts` — `AppError(statusCode, code, message)` subclasses, each with a
`code` but a hardcoded English `message`; `ValidationError` carries `fields`. `src/plugins/errorHandler.plugin.ts`
emits `{ error: { code, message, [fields] } }` and maps Fastify/AJV 4xx to `{ error: { code: "BAD_REQUEST", message } }`.
`src/models/common.schemas.ts` defines the `ErrorResponse` OpenAPI component (`errorRef`). ~29 test files assert
`.json().error…`.
**Target state:** a single documented envelope `{ error: { code, message, details? } }` where `details`
carries structured extras (validation `fields` move to `details.fields`); a central **error-code registry**
(stable `SCREAMING_SNAKE` codes, one source of truth); the error handler resolves `message` through a
**catalog seam** `resolveMessage(code, locale, fallback)` that in M25 returns the English baseline (M27 adds
`fa` + locale negotiation); AJV validation errors map to `VALIDATION_FAILED` + `details.fields`.
**Affected files (likely):** `src/utils/app-error.ts`, `src/plugins/errorHandler.plugin.ts`,
`src/models/common.schemas.ts`, new `src/i18n/error-catalog.ts` (+ `src/i18n/messages/en/*.ts`),
new `src/i18n/error-codes.ts`, and the ~29 test files asserting error shape.
**Sub-tasks:**

- [ ] Decide + apply the envelope (see Open Decision #1) — default recommendation: keep the `error` wrapper, add `details`.
- [ ] Central `error-codes.ts` registry; audit the coarse `BAD_REQUEST`/`FORBIDDEN` throws for codes that deserve granularity (no behavior change yet — just codes).
- [ ] `resolveMessage(code, locale='en', fallback)` seam + `messages/en` baseline catalog; error handler calls it.
- [ ] Move `ValidationError.fields` → `details.fields`; map Fastify/AJV schema errors → `VALIDATION_FAILED` + `details.fields` (field → message).
- [ ] Update `ErrorResponse` OpenAPI component + the `docs.test` posture assertion.
- [ ] Update the ~29 error-shape assertions to the ratified shape.
      **Acceptance Criteria (AC):**

1. Given any thrown `AppError`, When it reaches the handler, Then the response body is exactly `{ error: { code, message, details? } }` with the correct `statusCode`; `code` ∈ the registry.
2. Given a `ValidationError`, Then `details.fields` is a `{ field: message }` map and `code === "VALIDATION_FAILED"` (422).
3. Given a request that fails Fastify/AJV schema validation, Then the response is `VALIDATION_FAILED` (or the ratified validation code) with `details.fields` populated from AJV errors — never a bare 500.
4. Given an unexpected (non-`AppError`) throw, Then the response is `{ error: { code: "INTERNAL_SERVER_ERROR", message } }` (500) and the original is `request.log.error`-ed (no internal leakage in the body).
5. `resolveMessage("SOME_CODE", "en", fallback)` returns the catalog string when present, else the `fallback`; unknown code never throws.
6. The OpenAPI `ErrorResponse` component reflects the new shape and `docs.test` passes.
7. Every error-shape assertion in the suite is updated; full suite green.
8. 🔒 No error body exposes stack traces, SQL, or internal identifiers; 500 message is generic.
9. Backward-compat: the `code` values existing consumers already rely on are preserved (or the change is called out in the close-out) — no silent code renames.
   **Definition of Done (DoD):**

- [ ] All ACs covered by unit tests (`error-catalog`, handler) + updated integration assertions.
- [ ] `error-codes.ts` is the single registry; no orphan string codes in the handler.
- [ ] Catalog seam signature is M27-ready (locale param threaded, just not yet negotiated).
- [ ] Ties to `code-standards` + `personas` (🔒); no AI trace; style matches neighbors.
      **Test notes:** unit — catalog resolve (hit/miss/fallback), AJV→fields mapping; integration — one representative per status class (400/401/403/404/409/410/422/429/500) asserts the envelope.
      **Risks / edge cases:** the wrapper decision ripples across ~29 files — do it first and once; AJV error shape varies by keyword (required/type/format) — normalize; don't accidentally localize logs (logs stay English/structured).

---

### T25.2 — Backend skills authored `effort:M` · deps: T25.1 (informs response-contract skill)

**Goal / why:** Encode the new disciplines as reusable skills so every future task follows them without re-explaining.
**Personas:** 📦 Product/PM · 🧪 Testing · ⚡ Performance · 🏗 Architect · 🔒 Security.
**Current state:** `.claude/skills/` holds committed skills (architecture, code-standards, testing, …); no skill for response-contract, endpoint-testing, perf-budget, or i18n.
**Target state:** four new committed `SKILL.md`s:

- `response-contract` — the envelope, code registry, catalog seam, "never hardcode a user-facing string" rule.
- `endpoint-testing` — the per-endpoint unit of work: scenario enumeration (status classes + **round-trip verification**: write→read-back, schedule→appears-at-T, delete→soft-vs-hard, authz 401/403), foldered test layout, dependency-graph annotation, and the rule that **new features must add endpoint tests** (extends `testing`).
- `performance-budget` — measure with the real harness (not vitest inject), optimize order (index → N+1 → projection → ETag/304 → cache last), targets (<100ms good / <50–30 great), **≤3 cycles then escalate to owner**.
- `i18n` — locale chain, catalog structure, code+message rule, notification locale-at-send, fallback (details land in M27; the skill captures the rules now).
  **Affected files:** `.claude/skills/{response-contract,endpoint-testing,performance-budget,i18n}/SKILL.md`.
  **Sub-tasks:**
- [ ] Author each SKILL.md in the house style of the existing skills (short, imperative, checklist-driven).
- [ ] Cross-link to `testing`, `code-standards`, `definition-of-done`.
- [ ] Update `testing`/`milestone-workflow` to reference `endpoint-testing` as mandatory for endpoint work.
      **Acceptance Criteria (AC):**

1. Each of the 4 skills exists, has a triggering description, and matches the existing skills' structure/tone.
2. `endpoint-testing` enumerates the required scenario classes and the round-trip verification rule explicitly.
3. `performance-budget` states the measurement method, optimization order, targets, and the 3-cycle escalation.
4. `response-contract` and `i18n` state the "no hardcoded user-facing string" rule and the catalog seam.
5. `testing`/`milestone-workflow` reference endpoint-testing so future milestones inherit it.
   **Definition of Done (DoD):**

- [ ] Skills readable, self-contained, consistent; no code, no AI trace.
- [ ] Owner can invoke each; descriptions are accurate.
      **Test notes:** n/a (docs). Sanity: skill list shows them next session.
      **Risks / edge cases:** keep them concise — skills are guidance, not essays; avoid duplicating the whole matrix spec (link it).

---

### T25.3 — Admin-repo skills authored (12) `effort:L` · deps: none (parallel)

**Goal / why:** Stand up the role-based skill library in the admin-panel repo so the admin-panel session designs/builds with PM/PO/UX/UI/QA/security discipline from day one.
**Personas:** all 7 (this task literally encodes them for the frontend).
**Current state:** the first client's admin repository (Next 16, React 19, Tailwind v4, shadcn-style) has `.mcp.json`, `mcp/`, GitLab issues — but no `.claude/skills/`.
**Target state:** 12 authored skills in that repo's `.claude/skills/`: `product-manager`, `product-owner`,
`senior-frontend`, `ux`, `ui`, `admin-experience`, `super-admin-experience`, `user-experience`, `qa-qc`,
`a11y-rtl`, `design-system`, `security-review`. Each: purpose, when-to-use, checklist, ties to the backend
OpenAPI contract + white-label theming + i18n/RTL.
**Affected files:** `.claude/skills/<name>/SKILL.md` in the first client's admin repository (×12).
**Sub-tasks:**

- [ ] Author the 12 skills; `a11y-rtl` and `design-system` (Tailwind tokens + white-label) are the owner-suggested additions.
- [ ] Reference the generated typed client (M31) and the endpoints matrix as sources of truth.
- [ ] Commit in the admin repo on a branch (owner handles push/MR there).
      **Acceptance Criteria (AC):**

1. All 12 skills exist in the admin repo with accurate descriptions and role-appropriate checklists.
2. `admin-experience`/`super-admin-experience`/`user-experience` capture the three viewpoints distinctly (incl. RBAC-aware UI, developer-tier visibility).
3. `design-system` covers white-label theming (colors + logo from Settings) and light/dark + RTL.
4. `a11y-rtl` covers RTL correctness (fa) + a11y basics.
5. Skills committed in the admin repo (not this repo).
   **Definition of Done (DoD):**

- [ ] 12 files present, consistent, self-contained; no AI trace.
- [ ] Committed on an admin-repo branch; owner notified for push/MR.
      **Test notes:** n/a (docs).
      **Risks / edge cases:** don't hard-couple to endpoints that may still change; keep them principle-level + link the contract. Confirm we author into the admin repo now vs. stage here first (Open Decision #4).

---

### T25.4 — OpenAPI endpoint inventory generator + matrix + dependency graph `effort:M` · deps: T25.1 (stable error component)

**Goal / why:** Turn the ~286-handler surface into a **single source of truth** table and a machine-readable
dependency graph — auto-generated, so the QA program (M30) is data-driven, not hand-maintained.
**Personas:** 🏗 Architect · 🧪 Testing · 📦 Product · ⚡ Performance.
**Current state:** `@fastify/swagger` is registered (`src/plugins/swagger.plugin.ts`); `fastify.swagger()`
returns the full OpenAPI object. No inventory/graph exists. `scripts/` runs via `tsx`.
**Target state:** `scripts/gen-endpoint-inventory.ts` boots the app (test config), reads `app.swagger()`,
and emits deterministically:

- `docs/endpoints/INVENTORY.md` — the matrix (columns below), one row per operation, sorted **infra → public → account → machine → back-office**, then by path. Regenerable; hand-annotated columns preserved via a merge (don't clobber `DependsOn`/`Scenarios`/perf columns on re-gen).
- `docs/endpoints/endpoints.graph.yaml` — `{ id, method, path, tier, auth, featureFlag, dependsOn[], settings[] }` per endpoint (dependsOn/settings seeded empty for hand-fill), + a generated Mermaid `graph.mmd`.
  Wire `npm run gen:inventory`.
  **Proposed matrix columns (ratify in pilot):** `ID · Method · Path · Area · Auth (public/user/admin+cap) · Feature-flag · Tier · DependsOn · Settings · Scenarios (#) · Test file · Status (scen/tests/green/roundtrip) · p95 base · Target · p95 after · Cycles · Perf · i18n-ready · Notes`.
  **Affected files:** `scripts/gen-endpoint-inventory.ts`, `docs/endpoints/*`, `package.json` (script).
  **Sub-tasks:**
- [ ] Boot app in-process, pull `app.swagger()`; derive area/tier from tags + path; derive auth from security + capability preHandlers where detectable (else mark `?` for hand-fill).
- [ ] Emit INVENTORY.md with a **merge** step preserving hand-annotated cells on re-run.
- [ ] Emit endpoints.graph.yaml (+ Mermaid) with empty dependsOn/settings to hand-fill.
- [ ] `npm run gen:inventory`; docs/ is MCP-readable.
      **Acceptance Criteria (AC):**

1. Running `npm run gen:inventory` on a clean tree produces INVENTORY.md covering **every** operation in `app.swagger()` (count matches the spec's path×method count).
2. Output is **deterministic** (same input → byte-identical output; sorted).
3. Re-running after hand-annotating `DependsOn`/`Scenarios`/perf cells **preserves** those cells (merge, not overwrite).
4. `endpoints.graph.yaml` validates against a documented shape; every endpoint has a unique `id`.
5. A Mermaid graph renders the dependency edges present in the yaml.
6. 🔒 The generator uses the test/boot config and never hits external services or writes outside `docs/endpoints/`.
   **Definition of Done (DoD):**

- [ ] Generator covered by a smoke test (row count == spec op count; determinism).
- [ ] Columns ratified against the pilot (T25.6).
- [ ] No AI trace; script documented in README.
      **Test notes:** a small vitest that imports the generator's pure formatting fns + asserts count/determinism against a stub spec.
      **Risks / edge cases:** capability/auth isn't always statically inferable from the spec → allow `?` + hand-fill; the merge-preserve logic is the trickiest part — test it; hidden routes (`schema.hide`) like the WS route must be handled explicitly.

---

### T25.5 — Performance harness (autocannon) + budget config `effort:M` · deps: none

**Goal / why:** Produce the **real** latency numbers that go in the matrix (vitest `inject` timings are not latency), with a repeatable method so M30's cycles are trustworthy.
**Personas:** ⚡ Performance · 🧪 Testing · 🏗 Architect.
**Current state:** no perf tooling; `test/helpers/db.ts` seeds a test DB; no realistic-volume seed for perf.
**Target state:** `scripts/perf/bench.ts` (autocannon, devDependency) that: boots the app once, warms up,
drives a named endpoint (method + path + auth cookie + payload from a small fixture per endpoint id),
against a **realistic seed** (a `scripts/perf/seed-perf.ts` that inflates representative volumes), and writes
`docs/endpoints/perf/<id>.json` `{ id, p50, p95, p99, rps, samples, seedProfile, commit, date }`. A
`perf-budget.ts` config maps tier → target (e.g. reads <50ms p95, writes <100ms p95) used to flag pass/fail.
Wire `npm run perf:bench -- <id>` and `npm run perf:seed`.
**Affected files:** `scripts/perf/{bench,seed-perf}.ts`, `src/config` (none), `docs/endpoints/perf/*`, `package.json`, `perf-budget` config, README.
**Sub-tasks:**

- [ ] Add `autocannon` devDep (justify per `tooling`); pin.
- [ ] Realistic-volume seed profile (e.g. N entries/users/orders) separate from the tiny test seed.
- [ ] Bench runner: warmup + measured run, isolates app compute (localhost, keep-alive), writes JSON.
- [ ] Budget config + a pass/fail annotation the matrix can read.
      **Acceptance Criteria (AC):**

1. `npm run perf:bench -- auth.verify-otp` boots, warms, measures, and writes a JSON with p50/p95/p99 + meta.
2. Numbers are **stable** across runs on the same machine within a documented tolerance (report median of k runs).
3. The seed profile is deterministic and documented (so numbers are comparable over time).
4. Budget config classifies each result pass/⚠️/fail vs the tier target.
5. 🔒 Harness runs only against localhost/self; no external calls; secrets from test env.
6. ⚡ The harness itself doesn't distort results (warmup discarded; single app instance; GC noted).
   **Definition of Done (DoD):**

- [ ] One real endpoint measured end-to-end (used by the pilot).
- [ ] Method + tolerance documented in the `performance-budget` skill.
- [ ] No AI trace.
      **Test notes:** hard to unit-test timing; test the JSON writer + budget classifier (pure) + a smoke run in CI-optional mode.
      **Risks / edge cases:** CI machines are noisy → treat CI perf as advisory, real numbers on a fixed box; DB must be warm + realistically sized or numbers lie; don't let the harness become a flaky gate (advisory + trend, hard-gate only on big regressions).

---

### T25.6 — Pilot: 5 auth endpoints end-to-end `effort:L` · deps: T25.1, T25.2, T25.4, T25.5

**Goal / why:** Run the **entire** per-endpoint unit of work on 5 real endpoints to ratify the template, matrix
columns, test layout, and perf method before scaling to batches of 5.
**Personas:** all 7 (this is the dry run of the whole program).
**Current state:** auth mounted at `/auth` + `/me`; strong integration tests already exist but not organized as the per-endpoint QA suite with scenario docs + measured p95.
**Target state:** for the 5 auth endpoints — **OTP request**, **OTP verify/login**, **token refresh**, **logout**,
**GET /me** — produce: a scenario doc each (`docs/endpoints/scenarios/auth/<id>.md`: happy 200/201, negative
400/401/403/429, edge cases, round-trip/verification, security), foldered tests (`test/endpoint/auth/<id>.test.ts`
per Open Decision #2), a run, measured p95 via T25.5, and filled INVENTORY.md rows + graph edges (verify depends
on request; refresh/logout/me depend on a valid session).
**Affected files:** `docs/endpoints/scenarios/auth/*`, `test/endpoint/auth/*`, `docs/endpoints/INVENTORY.md` (rows), `docs/endpoints/endpoints.graph.yaml` (edges), `docs/endpoints/perf/*`.
**Sub-tasks:**

- [ ] Confirm the 5 exact routes/methods from `src/routes` and the auth/2FA branch (verify → maybe 2FA challenge).
- [ ] Scenario docs enumerating every status class + round-trip (e.g. request-OTP then verify actually logs in; refresh rotates; logout invalidates; /me reflects session).
- [ ] Foldered tests implementing the scenarios (reuse `test/helpers`; formalize a small factory if needed).
- [ ] Run + capture p95; fill matrix + graph; note any endpoint already <target.
      **Acceptance Criteria (AC):**

1. Each of the 5 endpoints has a scenario doc covering happy + every applicable negative status + round-trip verification + a security scenario (401/403 where relevant).
2. Each has a foldered test file; all pass; the suite stays green.
3. Round-trip is actually asserted (e.g. after login, `GET /me` returns the authed identity; after logout, `GET /me` is 401).
4. Dependency edges are recorded in the graph (verify→request; refresh/logout/me→session) and drive test setup order.
5. p95 measured and written to the matrix for all 5; each flagged pass/⚠️/fail vs target.
6. The matrix columns + per-endpoint template are ratified (or amended) based on this run.
7. 🔒 auth-specific: no code/OTP leakage in responses; rate-limit paths (429) exercised; enumeration-safe messages preserved.
   **Definition of Done (DoD):**

- [ ] All ACs verified by the new tests; full suite green.
- [ ] Owner reviews + ratifies the template/columns (explicit sign-off).
- [ ] `endpoint-testing` skill updated with anything learned.
- [ ] No AI trace.
      **Test notes:** integration/endpoint level; reuse the app-boot + db-reset harness; use distinct IPs for rate-limited routes (carried gotcha).
      **Risks / edge cases:** OTP + 2FA branching makes "login" multi-step — the scenario doc must model the 2FA fork; rate-limit persistence across tests (distinct IP); perf of `/me` vs OTP-send differ wildly → good calibration sample.

---

### T25.7 — M25 close-out `effort:S` · deps: T25.1–T25.6

**Goal / why:** Land the milestone cleanly and update the knowledge stores.
**Personas:** 📦 Product · 🧪 Testing.
**Sub-tasks:**

- [ ] README: response-contract section + the new `gen:inventory` / `perf:bench` scripts.
- [ ] MCP note + memory (`i18n-qa-admin-program`, `current-position`) updated to M25 done, pointing at the matrix.
- [ ] Green gate; commit per-task; push + MR + merge per owner authorization.
      **Acceptance Criteria (AC):**

1. README documents the contract + scripts; docs/endpoints is populated and MCP-readable.
2. Memory + MCP reflect M25 complete and the ratified template.
3. Green gate passes; branch merged; local `main` synced.
   **Definition of Done (DoD):**

- [ ] Docs/knowledge current; gate green; no AI trace.
      **Test notes:** docs.test covers the contract; inventory smoke test green.
      **Risks / edge cases:** keep the matrix out of `git add -A` mistakes — stage explicit paths.

---

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-25.1:** ESLint rule banning raw user-facing string literals in `throw new *Error("…")` (force catalog codes) — enforces the no-hardcode rule mechanically · M27 · S.
- **IDEA-25.2:** Contract-response validation in tests (assert every response validates against its OpenAPI schema) — turns the spec into an enforced contract for the admin client · M30 · M.
- **IDEA-25.3:** Golden/snapshot response fixtures per endpoint (real example payloads for the admin devs) · M30 · M.
- **IDEA-25.4:** Perf trend chart (append each run's p95 to a history JSON + render) · M30 · S.
- **IDEA-25.5:** Generate the typed admin client in this milestone already (openapi-typescript) so skills can reference it · pull M31's client task earlier · M.
- **IDEA-25.6:** A `GET /docs/graph` endpoint (or MCP tool) serving the dependency Mermaid live for onboarding · M31 · S.

## Risks & open questions (need owner answers before T25.1 / T25.6)

1. **Envelope shape (biggest):** keep the existing `{ error: { code, message, details? } }` **wrapper** (least churn, ~29 tests lightly touched, backward-compatible with the admin panel), or flatten to `{ code, message, details }` as literally described (breaks current consumers + more test churn)? **Recommendation: keep the `error` wrapper, add `details`.**
2. **Test tree:** new `test/endpoint/<area>/<id>.test.ts` tree for the per-endpoint QA suite (keeps it distinct from feature `test/integration/*`), or extend `test/integration`? **Recommendation: new `test/endpoint/` tree.**
3. **Perf tool:** `autocannon` (npm devDep, in-repo, scriptable) vs `k6` (separate binary, more features)? **Recommendation: autocannon.**
4. **Admin skills location:** author the 12 admin skills directly into `.claude/skills/` of the first client's admin repository and commit on a branch there now, or stage them in this repo first? **Recommendation: author directly into the admin repo on a branch.**
5. **Pilot endpoint set:** confirm the 5 = OTP-request, OTP-verify(login), refresh, logout, GET /me (2FA fork modeled in the verify scenario). OK, or swap one for an admin-login to also exercise the admin auth path?
