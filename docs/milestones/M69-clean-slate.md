# Milestone M69 — Clean Slate: client identity out, guard in (task breakdown)

**Status:** ✅ **APPROVED by the owner (2026-09-28).** Epic #1159. No feature code written.
**Programme:** P1 Core Foundation (`docs/milestones/P1-core-foundation.md`) — first milestone.
**Standing rules:** `docs/milestones/lane-contract.md`.

---

## Recap

**From:** the core still speaks as the client it was first built for. Measured at `ef88f165` with
the denylist below: **127 tracked files and 380 hits outside the historical records.** That is 97
test files, 12 files in `src`, 7 seed files, and 11 config, tooling and docs files. The seed
installs a luxury storefront: a concierge form, a house-brand saddle bag "Made in Italy", a
demo customer on a Milan shopping street, and a sample study-visa immigration case. The knowledge MCP
server carries the first client's name. Five `.env` values (four secrets and the admin password) are
the same strings the client's delivery carries. Nothing stops any of this from coming back.

**To:** zero client identity in the live tree, enforced by a gate step that fails closed. The seed
content is brand-neutral but keeps its **structure**, so M71 can move it into recipes without
rewriting it a second time. The shared secrets are rotated, and `OTP_PEPPER` is provisioned like
the other three.

**Owner's words (2026-09-28):** _«پروژه مشتری اول رو ... جدا کردم ... الان دیگه اینجا توی این ریپو کاری
بهش نداریم پس تمام رد پاهاش رو میتونیم پاک کنیم»_ and _«در مورد پروژه مشتری دوم ... هرچی اسم و نشونی
ازش هست رو میتونیم بریزیم دور»_.

**Effort:** M — 7 tasks: 4 S · 3 M. About 1.5 weeks.

**Depends on:** nothing. **Blocks:** everything after it, because the guard should be live before
any code moves.

---

## Entry criteria

- [ ] Owner approval of this breakdown.
- [ ] Q69.1 answered (the `.claude/` files and the MCP server name).
- [ ] Rebased on `origin/main`; `prisma generate` and `migrate deploy` re-run; `vendor/` rebuilt
      with `node scripts/vendor/renderer.mjs`.

## Exit criteria (the milestone DoD)

1. `npm run neutrality:check` reports **zero** offenders with **no baseline file** and only the
   exemptions D69.2 lists. It is a step in `scripts/gate/definition.ts` and runs in CI.
2. The guard is sabotage-verified: a denylisted term added to one `src` file and one test file
   turns it red, and the file is restored with `git checkout --`. The break is recorded in
   `docs/mr/<branch>.md`.
3. The full gate is green, each command read from the gate log's `The gate passed/failed` line.
   **Test count unchanged or higher.** No test was deleted to get there. Every edited assertion
   still asserts the same property, and D69.3 explains how that is shown.
4. `.env.example` and `bootstrap:secrets` cover every required secret in `src/config/env.schema.ts`.
5. Every Italy-as-a-country fixture (`{ code: "IT", isEu: true }`, Italian VAT) is **unchanged**. The
   milestone removed a client, not a country.

---

## Decisions taken in this breakdown

**D69.1 — the neutral identity.** Demo and test content uses **"Quarkino Demo"** as its brand,
`@example.test` for addresses, and `https://www.example.com` for URLs. Our own product name
belongs to no client and is not a trademark risk, and `example.*` is reserved by RFC 2606.
Test-only names stay descriptive (`"Site title"`, `"Ops"`) rather than branded.

**D69.2 — what the guard does not read, and why.**

| Exempt path                                                   | Why                                                                                                                   |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `docs/milestones/**`, `docs/mr/**`, `docs/research/**`        | Historical records (OD1). Rewriting them changes nothing a reader acts on, and git history keeps the old text anyway. |
| `tools/project-mcp/knowledge/**`, `tools/project-mcp/data/**` | Internal development knowledge, the same class as the project memory.                                                 |
| `.claude/**`                                                  | Owner-edited only (standing rule). Q69.1 hands the two files to the owner.                                            |
| `scripts/neutrality/policy.ts`                                | The denylist itself.                                                                                                  |

Nothing else is exempt: not `test/`, not `prisma/`, not generated docs.

**D69.3 — how an edited assertion is shown to be the same assertion.** When a test's literal
changes (the first client's abbreviation → `"Site title"`), the commit changes only the literal and its fixture together.
The M69 MR body lists every test file touched, and for each file the **test count before and after
is equal**. A test whose meaning depended on the client's data, for example "the EU ships free",
keeps its data in a test fixture. It never loses the data.

---

## Q69.1 — for the owner: the two `.claude/` files and the MCP server name

`git grep` finds client names in one file under `.claude/skills` and one under `.claude/commands`.
Separately, `.mcp.json` registers the knowledge server under a name that carries the first client's brand, and
`.claude/skills/compact-prep` calls a tool under that name (`mcp__<old-server-name>__append_note`). Renaming the server
without editing that skill breaks `compact-prep`.

**Recommendation:** rename the server to `quarkino-core-knowledge` (T69.4, which edits
`.mcp.json`, `tools/project-mcp/package.json` and `server.mjs`). **You** make the matching one-line
edits in `.claude/skills/compact-prep` and in the two files above, in the same session. If you
prefer to keep the name, `.mcp.json` and `tools/project-mcp/{package.json,server.mjs}` join the D69.2
exemptions with that reason written next to them.

**Answered (owner, 2026-09-28):** the recommendation — rename to `quarkino-core-knowledge` in T69.4,
with the matching `.claude/` edits made in the same session.

---

## What the wider practice says

- **A denylist guard in CI is the standard control for "this must never appear here".** Kubernetes
  runs its `hack/verify-*.sh` scripts (boilerplate, spelling, forbidden imports) as required
  checks ([kubernetes/hack](https://github.com/kubernetes/kubernetes/tree/master/hack)), and the
  pattern is always the same: the list lives in the repository and the check fails the pipeline.
  This repo already does it for licences (`scripts/licences/`), and M69 mirrors that layout:
  `check.ts`, `lib.ts`, `policy.ts`.
- **A ratchet before zero** is how a large repository adopts a new invariant without a flag day.
  The check fails on anything _new_ while the existing offenders are paid down, then flips to zero.
  This repo used the same shape for the bounds baseline (`scripts/contract-audit/bounds-baseline.ts`).
- **RFC 2606** reserves `example.com`, `example.net`, `example.org` and the `.test` TLD for
  exactly this use ([RFC 2606](https://www.rfc-editor.org/rfc/rfc2606)).
- **Shared secrets between two deployments are one secret.** Once the client's delivery holds the
  same `JWT_SECRET`, whoever holds that delivery can mint tokens this instance accepts. The only
  remedy is rotation ([OWASP Secrets Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Secrets_Management_Cheat_Sheet.html)).

## What the Quark precedent actually shows

Client modules lived inside Quark's shared codebase (two legacy-platform clients), and the report shows the same
drift starting here **in data first**: nine seed modules carried the first client's content before any client
code did. Quark never had a guard, so the drift was only ever caught by a person reading. The
fix is to make the compiler's cousin, CI, do the reading.

---

## Task dependency order

```
T69.1  denylist + neutrality:check in ratchet mode ── first: it is the worklist and the net
  ├── T69.2  seed content neutralised
  ├── T69.3  test suite neutralised            (after T69.2 where tests read seed content)
  ├── T69.4  source, schema comments, scripts, tooling, live docs
  ├── T69.5  secrets: OTP_PEPPER provisioned, shared secrets rotated   (independent)
  └── T69.6  product overview: two claims corrected                     (independent)
T69.7  flip to zero tolerance ── last
```

**Effort roll-up:** T69.1 M · T69.2 M · T69.3 M · T69.4 S · T69.5 S · T69.6 S · T69.7 S.

---

### T69.1 — The client denylist and `neutrality:check`, in ratchet mode `effort:M` · deps: none

**Goal / why:** Turn "no client identity in the core" from a hope into a gate step before any
cleanup starts. The check's first output **is** the milestone's worklist, and it stops new
offenders from arriving while the old ones are removed.

**Personas:** 🔒 Security · ⚙️ DevOps · 👨‍💻 DX · 🧪 QA

**Current state:** No check exists. The last client sweep was manual, done for the delivery cut in
the other direction (`memory/two-repos-split.md`). `scripts/licences/{check,lib,policy}.ts` is the
closest precedent: a policy file, a pure library and a CLI.

**Target state:** `scripts/neutrality/policy.ts` holds the denylist (case-insensitive regexes with a
reason each) and the D69.2 exemptions. `scripts/neutrality/lib.ts` scans `git ls-files` output (so
untracked and ignored files are never read) and returns offenders as `(path, term, line)`.
`scripts/neutrality/check.ts` compares them to `scripts/neutrality/baseline.json` and fails on any
offender **not** in the baseline, and on any baseline entry whose count **rose**.
`npm run neutrality:check` is added to `scripts/gate/definition.ts` in the `static` group, in CI and
locally.

**Affected files (likely):** `scripts/neutrality/{policy,lib,check}.ts` (new),
`scripts/neutrality/baseline.json` (new, temporary), `scripts/neutrality/lib.test.ts` (new),
`package.json`, `scripts/gate/definition.ts`, `tsconfig.scripts.json`.

**Sub-tasks:**

- [ ] ST1 Write the denylist: the first client's brand in every spelling, its abbreviation
      (word-bounded, so it catches the test-domain addresses, the example URLs and the dummy order
      prefix), its signature service, the second client's name in Latin and Persian script, the
      names of three legacy-platform clients and the legacy board module path, the demo street, the
      demo house brand and the sample immigration programme. Each has a one-line reason.
- [ ] ST2 A pure scanner over `git ls-files -z`, skipping binaries the way `git grep -I` does.
- [ ] ST3 Baseline written from today's tree; `--update-baseline` exists only to **shrink** it.
- [ ] ST4 Gate wiring; the gate count in `memory/ten-command-gate.md` and `scripts/gate/definition.ts`
      comments updated.

**Acceptance Criteria (AC):**

1. Given today's tree, when `npm run neutrality:check` runs with the new baseline, then it exits 0
   and prints the offender total (**127 files / 380 hits ± what the denylist's final wording adds**,
   with the members listed in the baseline, not only the count).
2. Given a new file `src/x.ts` containing the first client's abbreviation, when the check runs, then it exits non-zero and
   names `src/x.ts`, the term, and the line.
3. Given a baseline file whose count for `test/a.test.ts` is 3, when that file gains a fourth hit,
   then the check fails and names the file with "3 → 4".
4. Given `--update-baseline` would **add** an entry or **raise** a count, then it refuses and exits
   non-zero. It only removes entries or lowers counts.
5. Given a path under any D69.2 exemption, when it contains a denylisted term, then it is not
   reported, and `--explain` lists every exemption that suppressed a hit together with its reason.
6. Given an untracked file or a `.gitignore`d file (for example `.env`) that contains a term, then
   it is **not** read. The scanner's input is `git ls-files`, and a test proves that `.env` is never
   opened.
7. Given `const cp = str.codePointAt(0)`, then the legacy-client term (word-bounded) does **not** match it (the `codePoint`
   false positive the report's sweep met), and a unit test pins that case.
8. Given `{ code: "IT", name: "Italy", isEu: true }`, then no term matches it. A unit test pins that
   Italy as a country is **not** an offender.
9. The check runs in under 3 s on the full tree (it is a `static` gate step), measured and recorded
   in the MR.
10. 🔒 The check never prints a matched line longer than 160 characters and never reads a file
    outside the repository root.

**Definition of Done (DoD):**

- [ ] All ACs verified by `scripts/neutrality/lib.test.ts` (unit) and one gate run.
- [ ] Sabotage: a term added to `src/` → red → `git checkout --` → green. sha256 recorded before
      and after.
- [ ] `docs/milestones/lane-contract.md` gains one row: "neutrality: green because a path was
      exempted" names the `--explain` output as the thing to read.
- [ ] No AI trace; style matches `scripts/licences/`.

**Test notes:** Unit-test the scanner against in-memory file lists; never touch the real tree in
unit tests. One integration-style test runs the CLI against a temporary git repository.

**Risks / edge cases:** Persian terms need NFC normalisation before matching; the second client's Persian name may be
written with a ZWNJ between its two parts. The regex must allow `‌?` between the two words. Binary
fixtures under `test/fixtures` must be skipped, not decoded.

---

### T69.2 — Seed content neutralised, structure kept `effort:M` · deps: T69.1

**Goal / why:** Replace every piece of client content in the seed with neutral content **of the
same shape**. M71 then moves files into recipes without re-deciding content, and every engine
feature the seed demonstrates (inheritance, reverse relations, specs, albums, cases, UGC, i18n
sisters) stays demonstrated.

**Personas:** 📊 Product · 🗄️ Data · 🧪 QA

**Current state:** `prisma/seed/content.ts:9` seeds "the real first-client content model + copy", including
four concierge blocks and a concierge page. `catalog-data.ts` seeds
house-brand products "Made in Italy". `catalog.ts:155` has "fixed luxury section copy". `seed.ts`
seeds a concierge form (`seed.ts:296`) and a demo customer on a Milan shopping street
(`seed.ts:142`). `cases.ts` seeds an "Immigration case intake" and a sample study-visa
program. `relations.ts` and `specs.ts` demonstrate on `demo_method`/`demo_program`, which is
The second client's shape. `taxonomy.ts` seeds "Guides › Visas / Housing". Comments in `currency.ts`,
`tax.ts` and `shipping.ts` describe behaviour as "the first client's".

**Target state:** No denylisted term under `prisma/`. The content has D69.1's identity and the same
structure: the same content types, field kinds, block kinds, relation and inheritance shapes, the
same number of sample products with the same kinds (physical, digital), the same forms minus the
concierge form, and a neutral case type. **Commerce behaviour is unchanged** (EUR, the 22 %
standard class, EU-free shipping). Those values are not client names, and changing them is M71's
job with recipe inputs. Only the comments stop calling them "the first client's".

**Affected files (likely):** `prisma/seed.ts`, `prisma/seed/{content,catalog,catalog-data,cases,relations,specs,taxonomy,settings,currency,tax,shipping,menus,i18n}.ts`.

**Sub-tasks:**

- [ ] ST1 Content: home, header, footer and journal copy rewritten neutrally; the four
      concierge blocks and the page removed; the `contact-us` form kept.
- [ ] ST2 Catalog: brands, collections and products replaced one-for-one (same count, kinds and
      price shapes).
- [ ] ST3 Case engine demo becomes a neutral **service request** (intake form, program-like
      parent, announcements, FAQ). Same models touched as today.
- [ ] ST4 Relations and specs demos re-themed on a neutral inheritance pair (a **course** and a
      **course offering** that inherits it and overrides one field). Same relation kinds as today.
- [ ] ST5 Taxonomy re-themed; the demo customer's address becomes a neutral EU address in the same
      country, so shipping tests keep their zone.
- [ ] ST6 Comments that say "the first client's shipped behaviour" say "the default behaviour".

**Acceptance Criteria (AC):**

1. Given the neutralised seed, when `npm run neutrality:check` runs, then nothing under `prisma/`
   is reported, and the T69.1 baseline shrinks by exactly the removed entries.
2. Given a fresh test database, when `seedInstance()` runs, then it completes, and a second run
   changes nothing. The existing idempotency assertions in `content-seed.test.ts`,
   `catalog-seed.test.ts` and `menu-seed.test.ts` stay green, with literals updated only.
3. Given the seed before and after, when the **structure** is compared (content-type keys and their
   field kinds, block kinds, form field kinds, product count by `productKind`, relation edges by
   kind, spec groups by value type), then only the removed concierge artefacts differ. A one-off
   script prints both summaries into the MR.
4. Given `GET /forms/<concierge-slug>`, then it returns 404; given `GET /forms/contact-us`, then
   it returns the form.
5. Given the seeded catalog, when a checkout test buys the first physical and the first digital
   sample product, then totals, tax and shipping are **numerically identical** to before
   (EUR, 22 % inclusive, EU zone free). Commerce behaviour did not move.
6. Given `demo-instance.test.ts`, which walks every admin list over a seeded demo, then it passes
   unchanged apart from literals.
7. 🔒 Given the seed, then no seeded user, form or setting carries a real-world e-mail domain other
   than `example.test` or `example.com`.

**Definition of Done (DoD):**

- [ ] All ACs verified; the structure summary before and after is attached to the MR.
- [ ] No seed module loses an export M71 relies on (the export list is diffed).
- [ ] Style matches neighbours; no AI trace.

**Test notes:** Mostly existing integration tests with literals changed. One new unit test pins the
structure summary so M71 can reuse it as its parity check.

**Risks / edge cases:** Several `i18n.ts` sisters are Persian translations of the first client's copy and must
be re-translated, not deleted, or `seed-i18n.test.ts` loses coverage. Placeholder asset keys in
`media.ts` are content-addressed, so renaming an asset changes its key; keep the keys.

---

### T69.3 — Test suite neutralised `effort:M` · deps: T69.1, T69.2

**Goal / why:** Remove client identity from the ~97 test files without weakening a single
assertion. Most hits are incidental (test-domain e-mail addresses, site titles carrying the abbreviation, a multipart
boundary string), but a handful encode business rules that must survive as fixtures.

**Personas:** 🧪 QA · 🔒 Security

**Current state:** The first client's abbreviation appears case-sensitively in 31 test files (site titles, a
legal name, order numbers). Its test-domain addresses appear in dozens of e-mail literals,
an example URL in `src/services/content/field-validation.test.ts:131`, the house brand as a
brand id in `src/services/coupon/{effects,engine}.test.ts`, and the sample immigration programme in
`case-e2e.test.ts`. 19 test files assert client strings that come from the seed.

**Target state:** No denylisted term under `test/` or in `src/**/*.test.ts`. The same test count
per file, and the same property asserted (D69.3).

**Affected files (likely):** the files the T69.1 baseline lists under `test/` and
`src/**/*.test.ts`.

**Sub-tasks:**

- [ ] ST1 Mechanical pass: the test-domain addresses → `@example.test`, the example domain → `example.com`,
      the multipart boundary → `"----boundary"`, the abbreviation titles → `"Site title"`, the legal name → `Demo Company SRL`.
- [ ] ST2 Semantic pass: tests that assert seeded client content read the new neutral content, or
      move to a fixture under `test/fixtures/` when the property is not about the seed.
- [ ] ST3 Per-file test counts before and after, generated by a script (vitest `--reporter=json`)
      and pasted into the MR.

**Acceptance Criteria (AC):**

1. Given the tree after T69.3, then `neutrality:check` reports nothing under `test/` or in any
   `*.test.ts`.
2. Given the vitest JSON report before and after, then **every file's test count is equal**, and
   the suite total is equal or higher.
3. Given a test that asserted a client **business rule** (EU free shipping, one-of-one stock, the
   22 % inclusive price), then after the change it asserts the same numbers from a named fixture.
   The MR lists each such test next to the fixture that now carries its data.
4. Given the Italy-as-a-country fixtures (`seedItalianVat`, `{ code: "IT" … }`), then they are
   byte-identical before and after.
5. Given the multipart tests, when the boundary string changes, then the parser tests still cover
   a boundary containing `-` and alphanumerics (the property the old boundary exercised).

**Definition of Done (DoD):**

- [ ] Per-file count table in the MR; gate green.
- [ ] No test skipped, `.only`-ed or deleted. Grep for `.skip(` and `.only(` is unchanged.

**Test notes:** This task **is** tests. Run affected files in isolation first
(`scripts/test-impacted.ts`), then the full gate.

**Risks / edge cases:** Seeded counts ("3 sample products") pinned in tests stay equal because
T69.2 kept the structure; if a count moves, T69.2 broke its own AC3.

---

### T69.4 — Source, schema comments, scripts, tooling and live docs `effort:S` · deps: T69.1, Q69.1

**Goal / why:** Clear the remaining live surfaces: code comments that explain behaviour by naming a
client, generated and hand-written docs a new developer reads first, and the tooling names.

**Personas:** 👨‍💻 DX · 📊 Product

**Current state:**

- Comments naming the first or second client in `src/services/catalog/product-kind.ts:52`,
  `commerce/tax.panel.ts:139`, `commerce/tax/tax-context.service.ts:130`,
  `features/commerce.features.ts:6`, `settings/secret-settings.ts:16`, and `prisma/schema.prisma`
  lines 956, 2588, 5305 and 5824.
- `src/i18n` has one Persian string naming the client.
- `.gitlab-ci.yml:1` names the first client's backend.
- `docs/payments.md:3` opens with the first client's name ("... is not tied to one payment gateway").
- `docs/admin-panel-frontend-spec.md` is branded with the first client's name and shows its concierge form.
- `scripts/dummy/plan.ts:108` cleans orders by the first client's prefix on dummy orders.
- `scripts/gitlab/backlog-issues.json` has one hit.
- `tools/project-mcp/{package.json,server.mjs}` and `.mcp.json` name the server after the first client.

**Target state:** No denylisted term in any of these. Comments explain behaviour in product terms
("a one-of-one catalogue", "an instance whose tax union differs").

**Affected files (likely):** the list above, plus anything else the baseline names outside `test/`
and `prisma/seed`.

**Sub-tasks:**

- [ ] ST1 Code and schema comments (schema comments only; **no** schema change and no migration).
- [ ] ST2 `scripts/dummy/plan.ts`: prefix `DEMO-DUMMY-`, and the cleanup plan still finds orders
      created before the change (read both prefixes for one release, then the old one is removed
      in M71 T71.12).
- [ ] ST3 Live docs: `.gitlab-ci.yml` header, `docs/payments.md`, and the brand in
      `docs/admin-panel-frontend-spec.md` replaced by "the white-label brand from Settings" (the
      spec's substance is kept for whoever builds the panel).
- [ ] ST4 MCP rename per Q69.1.

**Acceptance Criteria (AC):**

1. Given the tree, then `neutrality:check` reports nothing outside `test/`, `prisma/` and the D69.2
   exemptions.
2. Given `prisma/schema.prisma` before and after, when `prisma migrate diff --from-schema <before>
--to-schema <after> --exit-code` runs, then it exits 0: **comments only**.
3. Given an order created with the old client-prefixed dummy order number, when `npm run dummy -- --clean` runs,
   then it is still removed (test in `scripts/dummy` tests).
4. Given the MCP rename, when the agent loads `.mcp.json`, then the server starts under its new
   name (manual check, recorded), and Q69.1's owner edits are listed in the MR as done by the owner.

**Definition of Done (DoD):**

- [ ] ACs verified; no behaviour change in `src` (the full suite is the proof).
- [ ] No AI trace.

**Test notes:** AC2 is a one-line CI-free check pasted into the MR.

**Risks / edge cases:** `docs/endpoints/**` is partly generated. If a generator emits an example
containing a client value, fix the **source** of the example, never the generated file, or
`gen:*:check` fails.

---

### T69.5 — Secrets: `OTP_PEPPER` provisioned, the shared development secrets rotated `effort:S` · deps: none

**Goal / why:** Close two gaps. First, a fresh install cannot start without a hand-set `OTP_PEPPER`,
because `bootstrap:secrets` generates only three of the four required secrets. Second, this
repository's development secrets are the same strings the client's delivery carries.

**Personas:** 🔒 Security · ⚙️ DevOps

**Current state:** `src/lib/secrets/env-provision.ts:15` sets
`ENV_SECRET_KEYS = ["JWT_SECRET", "COOKIE_SECRET", "ENCRYPTION_KEY"]`, while
`src/config/env.schema.ts:65` requires `OTP_PEPPER` (min 32). `memory/two-repos-split.md` records
that the client's `.env` carries this repo's `JWT_SECRET`, `COOKIE_SECRET`, `OTP_PEPPER`,
`ENCRYPTION_KEY` and `ADMIN_PASSWORD`. `.env.example` holds empty values for all four (verified
2026-09-28).

**Target state:** `OTP_PEPPER` is generated if absent and never rotated silently. The owner rotates
`JWT_SECRET`, `COOKIE_SECRET`, `OTP_PEPPER` and `ADMIN_PASSWORD` in the local `.env` from a
documented procedure. **`ENCRYPTION_KEY` is rotated at the M73 database rebuild**, because rotating
it now orphans every encrypted setting in `quarkino_core`, a database this lane does not modify.

**Affected files (likely):** `src/lib/secrets/env-provision.ts`, its test,
`scripts/bootstrap-secrets.ts`, `docs/production-checklist.md`, `.env.example` (comment only).

**Sub-tasks:**

- [ ] ST1 Add `OTP_PEPPER` to `ENV_SECRET_KEYS` (32 random bytes, base64url).
- [ ] ST2 `--rotate <KEY>` for the three rotatable keys, with an explicit consequence line for each
      (sessions end; pending OTPs die). `ENCRYPTION_KEY` keeps its existing refusal.
- [ ] ST3 A runbook section: what each rotation invalidates, in order.
- [ ] ST4 List the CI/CD variable **names** (`glab api …/variables`, keys only) and record whether
      any of the rotated keys exists there. Values are never read.

**Acceptance Criteria (AC):**

1. Given a `.env` with no `OTP_PEPPER`, when `npm run bootstrap:secrets` runs, then `OTP_PEPPER`
   is written with ≥ 32 characters, and the output names the key, never the value.
2. Given a `.env` that already has `OTP_PEPPER`, when it runs again, then the value is unchanged.
3. Given `--rotate JWT_SECRET`, then only that key changes and the output states that every
   session is invalidated. Given `--rotate ENCRYPTION_KEY`, then it refuses exactly as today.
4. Given the env schema, when a test compares `ENV_SECRET_KEYS` with every schema key that is a
   generated secret, then they are equal. A secret added later without provisioning fails that
   test.
5. 🔒 Given any run, then no secret value appears on stdout, stderr or in the logger (asserted by
   capturing output in the test).

**Definition of Done (DoD):**

- [ ] ACs verified by unit tests of `env-provision.ts`; the owner has rotated the four keys locally
      (recorded by the owner, not by the lane).
- [ ] 🔒 Security review note in the MR.

**Test notes:** Unit tests against a temporary `.env` path (`BOOTSTRAP_ENV_FILE`).

**Risks / edge cases:** Rotating `OTP_PEPPER` breaks any OTP issued before the rotation. That is
correct, and the runbook says so.

---

### T69.6 — Product overview: two claims corrected to the truth `effort:S` · deps: none

**Goal / why:** The overview promises two things the code does not do. A product document that
overstates is how an owner ends up selling a capability that does not exist.

**Personas:** 📊 Product · 👨‍💻 DX

**Current state:** `docs/QUARKINO-CORE-PRODUCT-OVERVIEW.md` §14.1 (lines 474–477) says adding a
language is "one translation file" and "no line of code changes". In fact `KNOWN_LOCALES` is a
literal (`src/i18n/locales.ts:28-31`) and catalogues are imported explicitly in
`src/i18n/message-catalog.ts`. §2.3 promises "no fork", and there is no mechanism behind it yet.
The overview also carries one Persian mention of the client.

**Target state:** Each claim is stated as it is today, with a pointer to the milestone that makes
it true: §14.1 → M72 T72.6, §2.3 → M70 and M77.

**Affected files (likely):** `docs/QUARKINO-CORE-PRODUCT-OVERVIEW.md`.

**Acceptance Criteria (AC):**

1. Given §14.1, then it says what adding a locale takes today (a catalogue plus one entry in
   `KNOWN_LOCALES`) and links M72 T72.6.
2. Given §2.3, then it describes today's mechanism (feature toggles; client code in a separate
   repository) and links P1.
3. Given the document, then `neutrality:check` reports nothing in it.
4. Given the whole document, then every other "no code" or "no fork" sentence is listed in the MR
   and either confirmed against code or corrected.

**Definition of Done (DoD):**

- [ ] Owner reads the two paragraphs in the MR.

**Test notes:** Documentation only.

**Risks / edge cases:** None beyond scope creep. Rewriting the overview beyond these claims is
out of scope.

---

### T69.7 — The sweep to zero tolerance `effort:S` · deps: T69.2, T69.3, T69.4

**Goal / why:** Delete the baseline so the guard is a hard zero for good.

**Personas:** 🧪 QA · ⚙️ DevOps

**Current state:** After T69.2–T69.4, `baseline.json` should be empty.

**Target state:** `scripts/neutrality/baseline.json` is deleted and the ratchet code path removed.
The check fails on **any** offender, and the exemption list is exactly D69.2's.

**Affected files (likely):** `scripts/neutrality/{check,policy}.ts`, `baseline.json` (deleted),
`docs/milestones/lane-contract.md`.

**Acceptance Criteria (AC):**

1. Given the tree, then `neutrality:check` exits 0 with no baseline present.
2. Given the ratchet code, then it no longer exists (no dead `--update-baseline` flag).
3. Given a denylisted term in `src/`, `test/`, `prisma/`, `scripts/` or a live doc, then the check
   fails (sabotage-verified in each of those five places).
4. Given `policy.ts`, then its exemptions equal D69.2 exactly, and a unit test pins the list so an
   exemption cannot be added without a failing test to update.

**Definition of Done (DoD):**

- [ ] Sabotage evidence (five places) in the MR; gate green.

**Test notes:** Unit test pins the exemption list.

**Risks / edge cases:** None.

---

## 🔔 Notifications sweep

No task here changes state a user or an operator is told about. **No notification**, a recorded
decision.

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-69.1: A pre-commit hook** running `neutrality:check` on staged files only (sub-second).
  Catches a pasted client name before CI does. · any time · S — ✅ **done in M69** (#1157):
  `--staged` reads the index, `.githooks/pre-commit`, installed by `prepare`.
- **IDEA-69.2: Denylist from a CI variable** instead of a file, for the day the repository goes
  public. · at publication · S — ⏸ **deferred to publication** (#1158): a CI-held list would
  blind every local run; the design note on the issue proposes hashed tokens instead.

## Risks & open questions

1. **Q69.1** (above) needs the owner.
2. The denylist is itself a list of client names (programme risk 4).
3. False positives on common words: the denylist deliberately avoids `concierge`, `immigration`
   and `italy` alone, and T69.1 AC7/AC8 pin the known traps.
