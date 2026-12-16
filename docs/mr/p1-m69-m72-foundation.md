# P1 — M69 to M72: clean slate, module contract, data lifecycle, open registries

Branch `p1/m69-m72-foundation`, based on `docs/p1-core-foundation` (`54781e66`: the P1 breakdowns
and their issues), itself on `main` at `ef88f165`. One branch for four milestones, one commit per
task, by the owner's instruction of 2026-09-28.

**Baseline before the first task:** gate 11/11 — 15 495 tests passed, 11 skipped, 1 163 files.

## Progress

| Task        | Issue       | Commit                                                         | State    |
| ----------- | ----------- | -------------------------------------------------------------- | -------- |
| T69.1       | #1150       | `56b0d15b`                                                     | done     |
| T69.2       | #1151       | `11e0fe27`                                                     | done     |
| T69.3       | #1152       | `3b8507d6`                                                     | done     |
| T69.4       | #1153       | `4a860b6d`                                                     | done     |
| BUG         | #1275       | `b6564c80`                                                     | done     |
| BUG         | #1276       | `18aaf972`                                                     | done     |
| T69.5       | #1154       | `d2556a42`                                                     | done     |
| T69.6       | #1155       | `5644c226`                                                     | done     |
| T69.7       | #1156       | `83d63fb5`                                                     | done     |
| IDEA-69.1   | #1157       | `1771d339`                                                     | done     |
| DOCS        | #1282       | `a06443a0`                                                     | done     |
| BUG         | #1277       | `50612f93`                                                     | done     |
| IDEA-69.2   | #1158       | —                                                              | deferred |
| T70.0       | #1148       | `5de200de`                                                     | done     |
| T70.1       | #1160       | `0dc675ee`                                                     | done     |
| T70.2       | #1161       | `fe0af5ea`                                                     | done     |
| T70.3       | #1162       | `d8fd5406`                                                     | done     |
| T70.4       | #1163       | `87a59019` · `1a5b44e8`                                        | done     |
| T70.5       | #1164       | `bc12811e`                                                     | done     |
| T70.6       | #1165       | `920eda3f`                                                     | done     |
| T70.7       | #1166       | `4aa06ff4` · `4f65551d`                                        | done     |
| T70.8       | #1167       | `3c55a628`                                                     | done     |
| T70.9       | #1168       | `f6b7e4d2`                                                     | done     |
| IDEA-70.1   | #1169       | `3e3294f5`                                                     | folded   |
| IDEA-70.2   | #1170       | `3e3294f5`                                                     | deferred |
| TEST        | —           | `47bf2f70`                                                     | done     |
| FIX         | —           | `8eb7ebe1`                                                     | done     |
| T71.1       | #1172       | `725185ce`                                                     | done     |
| T71.2       | #1173       | `75731150`                                                     | done     |
| BUG         | —           | `7cfd9e02`                                                     | done     |
| T71.3       | #1174       | `a599b29b`                                                     | done     |
| T71.4       | #1175       | `828ad987`                                                     | done     |
| BUG         | #1284       | `f1e4b0bc`                                                     | done     |
| T71.5       | #1176       | `b625d0f1`                                                     | done     |
| T71.6       | #1177       | `6c744ca7`                                                     | done     |
| T71.7       | #1178       | `99383f69`                                                     | done     |
| BUG         | #1285       | `27119802`                                                     | done     |
| T71.8       | #1179       | `8d5d2587`                                                     | done     |
| T71.9       | #1180       | `4e3fabde`                                                     | done     |
| T71.10      | #1181       | `7784e422`                                                     | done     |
| T71.11      | #1182       | `f9d4369f` · `5d351459` · `6291fcf9` · `9078c2eb` · `76d1b428` | done     |
| T71.12      | #1183       | `8856b24b`                                                     | done     |
| IDEA-71.1   | #1184       | `470c0df9`                                                     | done     |
| IDEA-71.2–4 | #1185–#1187 | —                                                              | deferred |
| T72.1       | #1189       | `5ddbce2e`                                                     | done     |
| T72.2       | #1190       | `fade2fa9`                                                     | done     |
| T72.3       | #1191       | `4789fe7d` · `74d69e36`                                        | done     |
| T72.4       | #1192       | `b56dc382`                                                     | done     |
| T72.5       | #1193       | `9223848c`                                                     | done     |
| T72.6       | #1194       | `15c84ed1` · `ab014111` (+ `f5007da4`, `83275ac9`)             | done     |
| T72.7       | #1195       | `f5cf203e` (+ `1eb19eee`)                                      | done     |
| T72.8       | #1196       | `936e18cf`                                                     | done     |
| T72.9       | #1197       | `2237e80e` · `ea9cc9d8`                                        | done     |
| BUG         | #1289       | `f3da8f94`                                                     | done     |
| T72.10      | #1198       | `ae1293fa`                                                     | done     |
| IDEA-72.1/2 | #1199 #1200 | `62dea23e`                                                     | decided  |
| FLAKE       | (gate)      | `d95985a0`                                                     | done     |
| BUG         | #1278       | `cf78352a` · `ac3e4f94`                                        | done     |
| BUG         | #1279 #1290 | `62c68f1c` · `6d933e5c`                                        | done     |
| BUG         | #1280 #1291 | `718103d5` · `6d933e5c`                                        | done     |
| BUG         | #1286       | `e7b1db4c`                                                     | done     |
| BUG         | #1294       | `411bee43`                                                     | done     |
| BUG         | #1292       | `7206ff31`                                                     | done     |
| BUG         | #1293       | `553452c1`                                                     | done     |
| BUG         | #1278       | `314f3d60` · `ef83cf87` (follow-up)                            | done     |
| BUG         | #1280       | `d5e2ef44` (follow-up)                                         | done     |
| BUG         | #1281       | `5075895d` (M79 breakdown, proposed — not built)               | proposed |

## T69.1 — `neutrality:check`, in ratchet mode (#1150)

- `scripts/neutrality/{policy,lib,check}.ts`, laid out like `scripts/licences/`. Tests in
  `test/unit/neutrality.test.ts` (34), none of which spells a term: each term carries a `sample` in
  `policy.ts`, the only file allowed to hold the names.
- **Measured at the start:** 5 556 tracked files, 5 143 read (413 exempt, 9 binary), **131 files /
  394 hits** — the breakdown's 127 / 380 plus three spellings the first sweep missed:
  the demo street spelled without a space, a URL-encoded brand in an `otpauth://` example, and the
  the second client's case-number prefix. Run time **0.64 s** (budget 3 s, AC9).
- **Decided, not denylisted:** `italy`, `luxury`, `concierge`, `immigration` and the Persian word for
  migration are ordinary product words. The client copy that uses them is rewritten in T69.2/T69.4.
  The Persian مهاجر hits in the overview and `fa/content.ts` are "migration", not the client.
- **The ratchet fails on a FALL too**, not only on a new file or a rise: a baseline left at 5 after
  a file dropped to 3 would let two hits back silently. `--update-baseline` tightens and refuses to
  widen (AC4). The first baseline was written once from the tree by a one-off command, so the CLI
  has no path that grows it.
- Gate: **12 commands** now (`neutrality:check` in `static`, after `licences:check`; CI runs the
  static group, so it reaches CI with no `.gitlab-ci.yml` edit).
- Lane contract: new section "`neutrality:check` is green because a path was exempted" → read
  `--explain`.
- **Sabotage (committed first, restored with `git checkout --`):**
  - a term appended to `src/app.ts` and to `test/unit/neutrality.test.ts` → **red**, naming
    `src/app.ts:183  [brand-abbreviation]` and `test/unit/neutrality.test.ts:300`; restored,
    `sha256sum -c` OK for both (`5f3544a0…`, `0c744d20…`), the line gone, green again.
  - **the predicate itself:** one term deleted from `policy.ts` → **red** through "counts that
    fell" (`prisma/schema.prisma: 4 → 2`, …). A narrowed denylist cannot pass silently while the
    baseline exists; restored, green.

## T69.2 — Seed content neutralised, structure kept (#1151)

- The demo is now "Quarkino Demo" (D69.1): brand, settings, sender name, fa templates, social links
  on `www.example.com`. The catalogue keeps its three bags, two brands, four collections, prices,
  quantities and SELECT values; only names and copy changed (the brands were thin pseudonyms of
  real houses). Case demo → a **repair service** (`case_service` / `bag-repair`, proof of purchase,
  photo, warranty card — same statuses, transitions, doc slots). Relations → `demo_course` ←
  `demo_offering` (inherits, overrides the cost) + `demo_campus`; specs → `demo-course-requirements`
  on `demo_spec_course`; taxonomy Guides › Care / Styling; menus and header lose the concierge link
  (replaced, so item counts hold).
- **Removed, as the breakdown said:** the concierge page, its four block types, the concierge form
  and the five field definitions only they used (two sets: content pool and form pool — the form
  pool carried real fashion trademarks as SELECT options).
- **AC3, measured:** `test/helpers/seed-structure.ts` reads the seed's SHAPE back (types + field
  kinds + config keys + inheritance, block placements, form field kinds, products by kind,
  reference edges, spec value types, taxonomy depth, menu sizes, cases), pinned in
  `test/fixtures/seed-structure.json` by `test/integration/seed-structure.test.ts` (M71 reuses it).
  BEFORE (captured from the untouched seed) vs AFTER, through the six-key rename map: the **only**
  differences are the four concierge block types and placements, the page (en + fa), the form.
- **AC5, measured both ways:** the same case buys the seeded _featured_ product as the seeded demo
  customer; the OLD seed (stashed edits) and the NEW seed both give subtotal 320 000, shipping 0,
  net 262 295, VAT 57 705, total 320 000. There is no digital sample product, before or after.
- AC2 idempotency: a second `seedInstance()` leaves the structure identical (new case) + the
  existing seed tests green. AC7: every seeded address is `example.com`/`.test`; the SMTP sender
  fallback `no-reply@yourstore.com` (a registered domain) → `example.com`.
- **Found, handed to T69.4:** `src/config/env.schema.ts` defaults `EMAIL_FROM` to
  `no-reply@yourstore.com`, and `.env.example` uses that domain — an instance that forgot the
  variable sends as a real third party.
- **Handed to T69.3:** fixtures building real trademarks (`test/endpoint/public/_catalog-fixtures.ts`,
  `verification.test.ts`) and the `Acme Atelier` literals in tests that do not read the seed.
- Tests touched (literals only, per-file count unchanged): case-e2e 6, catalog-e2e 1, catalog-seed
  2, content-relations-e2e 2, content-seed 2 (the concierge assertion now asserts the page list is
  exactly `["journal"]`), seed-i18n 4, settings-seed 2. `scripts/perf/seed-perf.ts` read
  `case_program` behind an `if` that would have silently skipped the perf case — renamed.
- **Sabotage:** `excerpt` dropped from `blog-post`'s fields → the structure test red, naming
  `excerpt:TEXT`; `git checkout --`, sha256 OK, green.
- Exports of every seed module unchanged (diffed). Neutrality baseline **131 → 121 files, 394 →
  318 hits**.

## T69.3 — Test suite neutralised (#1152)

- **118 files** rewritten by one ordered rule set (addresses → `example.test/.com`, the multipart
  boundary → `----boundary` (still `-` + alphanumerics, AC5), the legal-name fixture → `Demo Company SRL`,
  document-number prefixes → `DEMO-`, site names → `Demo Site`, the concierge fixture → a sales
  enquiry form, the demo street, the second client's name → `Second Site`, the pseudonym brands →
  `house`/`second`). **Per-file test counts, vitest JSON reporter: 119 files / 1 445 tests before
  and after, no file differs.** No `.skip`/`.only` added or removed.
- **The same client's world beyond the denylist:** real fashion houses and products as fixtures in
  24 files (real fashion houses and their product names). Renamed keeping alphabetical order (`Alpine
Goods` < `Example Works`, `Birch 30` < `Kite 28`) so sorted assertions compare the same way. The
  **golden master was edited by the same mapping, not re-captured** — it still passes, which proves
  the payloads moved by the names only (note added to its header).
- **Two older guards folded into one scanner.** `no-client-brand` (#121: scanned only `src` +
  `prisma`, and missed the URL-encoded brand) and `no-client-infrastructure` (#529) now pin that
  `neutrality:check` covers what they forbade: policy gains `operating-company`, `client-host`,
  `third-party-trademark` (Unicode-aware boundaries; not bare `medusa` = Medusa.js, not bare
  `hermes`), and each term records its incidents' spellings in `history`, pinned by tests. Their
  test counts are unchanged (6 and 5); only the rsync-deploy rule is still a scan of its own.
- **Bug fixed — `npm run dummy -- --clean` removed no generated order since #121:** the factory
  numbers `ORD-DUMMY-…`, the cleanup deleted by the client's old prefix, and the test compared the
  plan with a copy of its own literal. Now `DUMMY_ORDER_PREFIX` / `dummyOrderNumber` in
  `prisma/factories/define.ts` are used by both, and the test asserts against what the factory
  WRITES. This supersedes T69.4 ST2/AC3 (no dual-prefix read: nothing has written the old prefix
  since #121, and the dev databases are rebuilt in M73 T73.6).
- **Sabotage:** the cleanup pointed back at a prefix the factory does not write → `dummy-plan`
  red ("only ever matches rows the factories tagged"); `git checkout --`, sha256 OK, green.
- One mechanical miss, caught by its own test: the upper-case sales address (the twin in a
  de-duplication test) became an invalid address; now `Sales@Example.com`.
- Country fixtures (`{ code: "IT" … }`, Italian VAT) untouched — no removed line mentions them.
- Baseline **121 → 16 files, 318 → 31 hits**; nothing under `test/` or in a `*.test.ts`. The check
  now takes ~1.0 s (the letter-aware lookbehind), inside its 3 s budget.

## T69.4 — Source, schema comments, tooling and live docs (#1153)

- **Comments** that explained behaviour by naming a client now say it in product terms: "a
  one-of-one catalogue", "an instance outside any tax union", "a content-only instance",
  `REPAIR-XXXX` as the case-prefix example. One was also **wrong**, not just named: the wallet enum
  said there was no Organization model; there has been one since M33 (`212ea5b4`), it just owns no
  wallet. The comment now says that.
- **AC2, measured:** `prisma migrate diff --from-schema <before> --to-schema prisma/schema.prisma
--exit-code` → `No difference detected.`, exit 0. Comments only, no migration.
- **Live docs:** `.gitlab-ci.yml` header, `docs/payments.md`, and the admin-panel spec: the topbar
  brand now comes from the instance (`site_title` + `logo` in `GET /config`) instead of a fixed
  name, and the submission example is a `sales-enquiry` form. `backlog-issues.json`: the out-of-scope
  note names no client.
- **Generated docs fixed at the source**, never by hand: the 2FA `otpauthUri` example in
  `src/models/security/security.schemas.ts` (→ `Quarkino%20Demo`) and the `/cart/gift` summary
  ("Toggle gift packaging"), then `gen:inventory` / `gen:bundles` / `gen:collection`; their
  `:check`s pass. Summary text only — no contract change.
- **The same client's voice, beyond the denylist:** "the luxury default" and "a luxury piece" in
  the inventory, checkout and video comments, the scenario doc for `GET /catalog/products/:slug`,
  the gift test's `describe` title. The email theme (`src/lib/email/theme.ts`) is **not** a
  comment: it is the first client's palette, rendered into every instance's mail. It gets its own
  issue and commit, next.
- **Found:** `EMAIL_FROM` defaulted to `no-reply@yourstore.com` and `.env.example` used that
  domain nine times — a registered third-party domain, so an instance that forgot the variable sent
  as someone else. Both now `example.com` (RFC 2606, reserved).
- **MCP server renamed** `quarkino-core-knowledge` (Q69.1): `.mcp.json`,
  `tools/project-mcp/{package.json,server.mjs}`. **AC4, checked:** the command `.mcp.json` names,
  sent `initialize` + `tools/list` over stdio, answered
  `serverInfo {name: 'quarkino-core-knowledge'}` with its four tools.
  **Owner's edits (`.claude/` is owner-edited only)** — three lines, needed before the next session
  uses them:
  - `.claude/skills/compact-prep/SKILL.md:57` `mcp__<old-server-name>__append_note` →
    `mcp__quarkino-core-knowledge__append_note` (and line 61 names the old roadmap memory file);
  - `.claude/commands/do-milestone.md:30` and `:35` — `mcp__<old-server-name>__*` →
    `mcp__quarkino-core-knowledge__*`.
- **AC3 not done as written, by decision (T69.3):** `--clean` does not read the old `…-DUMMY-`
  prefix. Nothing has written it since #121 (the factory writes `ORD-DUMMY-`); the cleanup was the
  broken half, and it is fixed. Dev databases that still hold older rows are rebuilt in M73 T73.6.
- Baseline **16 → 0 files, 31 → 0 hits.** The file stays until T69.7 deletes it and the check runs
  with zero tolerance.
- Tests: 8 files / 104 targeted (gift, neutrality, both coverage pins, OpenAPI validity, 2FA
  enrolment ×2, demo instance) green; `tsc` (app), ESLint, Prettier and `prisma format` clean.

## #1275 — every instance's email wore one client's logo and palette (found in passing)

- **Found while de-naming T69.4's comments:** `src/lib/email/theme.ts` was the first client's
  storefront palette (dark ground, gold rules, two display faces), and `src/assets/email-logo.png`
  was that client's **full logo**, attached as `cid:brand-logo` to every email every instance sent.
  `render.test.ts` pinned the attachment as intended ("branded chrome present"). The neutrality
  baseline read **zero** throughout: it skips binaries, and a colour is not a name. Filed as
  BUG-NOTIFY-02, M69, fixed here.
- **The shell is the instance's now.** `EmailBrand` (`name`, `logoUrl`, `accentColor`,
  `fontFamily`) is resolved by `src/services/notifications/email-brand.ts` from the same
  `branding` settings `GET /config` serves the storefront, once per send, and threaded to **every**
  render path through `RenderTarget.brand`: `notify()`, the digest close, the channel test, the
  event test send, the template preview, the operator test send. Without it the shell is neutral
  (light ground, dark text, grey rules) and named from `siteName`.
- **The logo is linked, not attached.** Research: hosted images are the one form consistent across
  clients. CID is unreliable in webmail, and a data URI is stripped by Gmail and blocked by Outlook
  (Twilio SendGrid, _Embedding Images in Emails: The Facts_; Mailtrap, _Embedding Images in HTML
  Email: Have the Rules Changed?_). All our renditions are WebP, which Outlook for Windows does not
  render, so the link is to the **original** upload, and only for PNG, JPEG or GIF. An SVG, a WebP,
  a private, infected or missing asset, or no absolute `PUBLIC_APP_URL` gives the text header, and
  the send never fails on decoration. Read through `findInstanceAsset` (#1112), because the `logo`
  setting is instance-wide.
- 🔒 **Operator text reaches an attribute only in a safe shape:** a hex colour, a plain family name
  (`'Inter', Arial, …`), an absolute http(s) URL. Anything else falls back to the default. Tests
  cover a second declaration, an attribute break-out, `javascript:`, `data:` and `cid:`.
- **A second defect in the same path:** a digest of N emails joined N complete HTML documents (N
  doctypes, headers and footers) with `<hr />`. Items render **bare** now (`RenderTarget.bare`), and
  `concatenate` puts one shell around them, including a window of one.
- **The guard it lacked:** `neutrality:check` refuses a tracked image outside `IMAGE_HOMES`
  (`test/fixtures/` only), always, baseline or not. Lane contract: "`neutrality:check` is green on a
  brand that is a picture".
- `package.json` `build` no longer copies `src/assets` (the directory is gone).
  `test/endpoint/_meta/storefront-reads.test.ts` declares `POST /newsletter/subscribe` as
  `instance-wide`: its confirmation email now reads the instance logo. The other three asset/org
  registries stayed green **because** the read goes through `findInstanceAsset`; with
  `findAssetById` they had failed (the asset-reference guard, operator-reach, and the
  `findAssetById` caller pin).
- Tests: `src/services/notifications/render/wrap.test.ts` (new, 26),
  `test/integration/email-brand.test.ts` (new, 11), the digest close +2, the neutrality suite +3,
  and `render.test.ts` one assertion (the `cid:` pin is replaced by the shell's closing tag). Sweep:
  369 files (every notification, email, `_meta` and unit test, plus anything importing `notify`):
  green after the four registry decisions above.

- **Sabotage (committed first; each restored with `git checkout --`, `sha256sum -c` OK):**
  - the digest item rendered with its own shell again (`bare: true` dropped) → the digest close
    test **red** on both new cases (one document, window of one);
  - `safeColor` passes anything through → `wrap.test.ts` **red** on four hostile colours;
  - the resolver reads the logo with `findAssetById` → the asset-reference guard and the
    `findAssetById` caller pin **red**, naming `email-brand.ts`;
  - the deleted logo restored and tracked under `src/assets/` → `npm run neutrality:check` **exit
    1**, naming the file; untracked and removed, exit 0, tree clean.

## #1276 — every email was declared English and left-to-right (found in passing)

- **Found while fixing #1275:** the shell hardcoded `<html lang="en">` with no `dir`, so every
  Persian message was laid out left to right and declared English (WCAG 3.1.1). No render path
  could do better: `TemplateSource` carried no locale. Filed as BUG-NOTIFY-03, M69, fixed here.
- **The shell follows the COPY, not the recipient.** `TemplateSource.locale` is the stored row's
  own locale, or `BUILT_IN_COPY_LOCALE` (`en`) for an event's built-in copy. The fallback chain
  can hand a `fa` reader English copy, and laying that out right-to-left would be the same defect
  the other way round; a test pins that case.
- `shellLanguage(locale)`: a language tag is validated (anything else is `en`), and the direction
  comes from `localeDirection` on the primary subtag (`fa-IR` → rtl). `lang` and `dir` are set on
  `<html>`, `<body>` and the content block, with `text-align` for Outlook. Many clients drop the
  document's own attributes, so the content says it again.
- Every path passes it: `notify()` and the test sends (the resolved template), the template preview
  (the row's, or the edited locale for an unsaved candidate), the channel test (its fixed English
  copy), and the digest (its first item's copy).
- Tests: `wrap.test.ts` +9 (tags, hostile tag, placement, through `renderForContract`),
  `notification-locale` +2 (a `fa` template → `lang="fa" dir="rtl"`; the English fallback for a
  `fa` reader → `lang="en" dir="ltr"`), digest close +1. Sweep: 370 files / 4 884 tests green.
- **Sabotage (committed first, restored with `git checkout --`, `sha256sum -c` OK):**
  `renderForContract` stops passing `template.locale` → `wrap.test.ts` and `notification-locale`
  **red** (2); the digest wraps with `locale: null` → the digest language test **red**. The digest
  has its own wrapping path, so it needs its own sabotage: the first one left it green.

## T69.5 — `OTP_PEPPER` provisioned, rotation with its consequences stated (#1154)

- `ENV_SECRET_KEYS` is four long: `OTP_PEPPER` is generated if absent (64 chars, base64url). Until
  now a fresh install that ran the bootstrap still could not boot. **AC4** derives the list from
  `env.schema.ts` (a string, `minLength ≥ 32`, no default) and requires each key to be required, so
  a fifth secret cannot be added to one side only.
- **`--rotate <KEY>`** for `JWT_SECRET`, `COOKIE_SECRET` and `OTP_PEPPER`: replaced in place
  (`withEnvValue`: first assignment rewritten, duplicates collapsed, `export` read, every other
  line byte for byte), with the consequence printed. `--rotate ENCRYPTION_KEY` and
  `--force-encryption-key` both refuse with the existing message and leave the file untouched. A
  key the file does not hold is refused ("rotate it where it is set").
- 🔴 **AC3's example consequence was wrong, measured.** "Rotating `JWT_SECRET` invalidates every
  session" is false: refresh tokens are opaque SHA-256 rows, so sessions survive and only 15-minute
  access tokens die. What the key also ends was not in the breakdown: **it keys every IP-address
  hash**, so a rotation silently lifts every single-address IP block. Filed as **#1277**
  (BUG-SECURITY-01), scheduled after T69.7. The CLI and the runbook state the truth now, and a
  test pins it. `COOKIE_SECRET` signs nothing today; `OTP_PEPPER` kills the codes in flight.
- **Found:** `writeFileSync`'s `mode: 0o600` applies only when it creates the file, so an existing
  `.env` (copied from `.env.example`, 0644) kept its mode while secrets were written into it. The
  CLI now `chmod`s. Its test asserts `0600` on a file that existed before.
- **Runbook** `docs/runbooks/rotate-secrets.md`: what each rotation ends, the IP-block procedure
  around `JWT_SECRET` until #1277, the order for rotating everything (including `ADMIN_PASSWORD`
  via the seed's upsert plus `POST /admin/users/:id/sessions/revoke-all`), and `ENCRYPTION_KEY`.
- **Also corrected:** the M73 breakdown (and #1207, T73.6) said to rotate `ENCRYPTION_KEY` with
  `--force-encryption-key`, which only ever refuses. The step is now "delete the line, run the
  bootstrap", on the empty database. `DEPLOY-STAGE.md` told operators to run
  `node scripts/bootstrap-secrets.ts`, which the script's own header says fails
  (`ERR_MODULE_NOT_FOUND`); it now says `npm run bootstrap:secrets`, and names four keys.
  `.env.example`, `README.md` and `docs/production-checklist.md` name the four and point at the
  runbook.
- **ST4, CI/CD variable names only:** the project holds `S3_ENDPOINT`, `S3_BUCKET`,
  `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY`, and the groups `quarkino/themes` and `quarkino`
  hold none. None of the rotated keys lives in CI.
- 🔒 **Security review.** No value reaches stdout or stderr on any path (asserted over generate,
  no-op, rotate and refuse, against every value in the file). The file is 0600 after every write.
  Rotation is opt-in per key, never implied. `ENCRYPTION_KEY` stays unrotatable.
- **Owner action (DoD):** rotate the local `.env` with the runbook's order. It is the lane's rule
  that the owner does this and records it.
- Tests: `test/unit/env-provision.test.ts` 5 → 17 (the CLI runs for real against a temporary
  `.env` with none of the secrets in its environment).
- **Sabotage (committed first, restored with `git checkout --`, `sha256sum -c` OK):**
  `OTP_PEPPER` dropped from `ENV_SECRET_KEYS` → **red** ×5, AC4 among them (the schema requires a
  secret nobody provisions); the CLI made to print the values it wrote → **red** on AC5, naming
  `OTP_PEPPER's value was printed`.

## T69.6 — The product overview says what is true (#1155)

**The two paragraphs the owner reads (DoD), in the document's language:**

- **§2.3, now "customisable per project — today, and after P1":** today a project changes **data**
  without code (feature toggles, content types and fields, forms, settings, branding, templates,
  order workflow), and none of it touches the core. Anything that needs **code** (a new domain
  with its own tables, a gateway, a behaviour change) is written in this repository today: the
  registries exist, but every definition is registered in the core's code, so a project with its
  own code is a copy of the core, and bringing core fixes to it is manual. The standing rule: a
  client's code never enters this repository. What makes "no fork" true is P1: 🕒 M70 (module
  contract), 🕒 M72 (open registries), 🕒 M77 (packaging). AC2.
- **§14.1, now "multilingual":** **enabling** a language the core already knows (English, Persian)
  is one setting, `i18n_enabled_locales`. **Adding** one takes code today: a full catalogue
  (`src/i18n/messages/<code>/`, 61 files), an entry in `KNOWN_LOCALES` and an import in
  `message-catalog.ts`. 🕒 M72 T72.6 makes it configuration. AC1.

**AC4, every other "no code / no fork / no deploy" sentence, checked against the code:**

| Where                       | Claim                                                                     | Verdict                                                                                                                                                                  |
| --------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| §1 list                     | full per-project customisation without changing the core                  | **corrected**: "today through data and settings; for a project's own code, after P1 (§2.3)"                                                                              |
| §1.2 item 2, §14.2          | colour, font, logo, direction, default locale from the panel, no redeploy | **confirmed** (`branding` settings via `GET /config`). Truer since #1275 and #1276: email now wears them. §14.2 says so                                                  |
| §1.2 item 3                 | each instance generates its own keys                                      | **confirmed**, and complete only since T69.5 (`OTP_PEPPER` was never generated)                                                                                          |
| §1.2 item 4, §4.3 (M35), §8 | custom fields, profile fields and forms without code or migration         | **confirmed**: JSON-per-entry fields, `ProfileFieldDefinition` + `profile.service.ts`, the form builder                                                                  |
| §3 table                    | "language activation without code" ✅                                     | **narrowed** to "languages the core already knows"                                                                                                                       |
| §12.1 (M35)                 | a new content type yields a panel form and list with no UI code           | **confirmed** for the backend half (`fields/metadata.service.ts` describes every form, filter and column); the panel itself is deferred by the owner                     |
| §14.1 bullet                | "no text is a hard-coded string"                                          | **corrected**: each notification's default copy is English in code, replaced per language by a stored template; email declares the copy's language and direction         |
| §14.1 bullet                | panel in English while the site is "in Italian"                           | **corrected** to Persian: Italian is not a known locale. The per-admin `panelLocale` is real                                                                             |
| §14.3                       | features on and off from the panel, no code                               | **confirmed**: `featureGated` answers 404 (`src/plugins/require-feature.ts`), dependency integrity in the feature registry                                               |
| §16 heading and intro       | extensibility without fork                                                | **corrected**: a "today" note — the registries are real extension points, all filled from fixed imports in the core; registering from outside comes with M72 and M70/M77 |
| §17 stateless               | more servers, no code change                                              | **qualified**: true with S3; the local media driver keeps files on that server's disk                                                                                    |

AC3: `neutrality:check` reports nothing in the document (it did not before either: the Persian word
for migration is the ordinary word, T69.1).

**Found, not fixed here:** the overview marks about forty shipped capabilities 🕒 "planned, no code
yet" — M33 to M48 are all closed on the tracker with no open issue. It undersells as badly as §2.3
oversold. It gets its own issue and commit, backed by code evidence per line.

## T69.7 — Zero tolerance (#1156)

- `scripts/neutrality/baseline.json` is **deleted**, and with it the code that read it:
  `compareToBaseline`, `shrunkBaseline`, `countsByFile` and `--update-baseline` are gone from
  `lib.ts` and `check.ts` (AC2). **Any** hit fails the step (AC1: the tree passes with no baseline,
  5 567 tracked files, 7 exemptions).
- **An unknown argument is refused (exit 2), not ignored.** A caller still passing
  `--update-baseline` expects a ratchet, and a check that quietly ran without one would answer a
  question it was not asked.
- Tests: the ratchet's six unit cases and its CLI case are replaced by: no baseline file exists; a
  `baseline.json` left in a repository is not read (one hit still fails); `--update-baseline` and
  any other argument exit 2; `--explain` still names every exemption. The exemption list is pinned
  to D69.2's seven paths by the T69.1 test (AC4).
- Lane contract: the `neutrality:check` section says the ratchet is gone.
- **Sabotage in the five places (AC3; committed first, each restored with `git checkout --`,
  `sha256sum -c` OK):** the `brand-abbreviation` term's sample appended to `src/app.ts`,
  `test/unit/gate-definition.test.ts`, `prisma/seed.ts`, `scripts/gate/definition.ts` and
  `docs/payments.md` → `npm run neutrality:check` **exit 1** each time, naming `path:line
[brand-abbreviation]`. After the fifth restore: exit 0, 5 567 files, 7 exemptions.

## IDEA-69.1 — A pre-commit hook over what the commit adds (#1157)

- `npm run neutrality:check -- --staged` scans the **index**: the files a commit adds, copies,
  renames or modifies (`git diff --cached --raw -z`), read as they will be committed
  (`git show :path`). A name staged and then cleaned only on disk is still caught, and a file
  cleaned and staged is not blamed for what the working tree holds. Staged symlinks and
  submodules are skipped, as the tree scan skips links. The image rule applies too.
- `.githooks/pre-commit` runs it, after asking nvm for `.nvmrc`'s Node, because a login shell's
  default Node on this machine is 14. It is bash, not sh: `nvm.sh` does not load under dash, which the first
  version found by failing its own commit. With no Node of the pinned major it stops with the fix
  (`nvm use`, or `--no-verify`) instead of a stack trace from tsx. `scripts/hooks/install.mjs`, run by `npm install` through
  `prepare`, sets `core.hooksPath` to `.githooks`. It never fails an install: it does nothing
  without `.git` (Docker) or under `CI`, and leaves a developer's own `core.hooksPath` alone.
  `git commit --no-verify` skips it. The gate and CI still scan the whole tree.
- **Checked end to end here:** installed, a probe file with a term staged, `git commit` → exit 1
  naming `src/zz-hook-probe.ts:1 [brand-abbreviation]`, HEAD unchanged; probe removed. This commit
  was then made from a shell with Node 14 on its path, through the hook.
- Tests: `neutrality.test.ts` +4 (`--staged`: index over disk, disk not blamed, only staged,
  image and symlink); `git-hooks.test.ts` new, 6 (installer: no repository, CI, set and
  idempotent, a developer's own path kept; the hook's command; `prepare`) + the too-old-Node stop.
- **IDEA-69.2 (#1158) deferred to publication**, with the reasoning and a design note on the issue.

## #1282 — The overview's "planned" markers, and the gaps behind them (found in T69.6)

- **Evidence first.** Every milestone the overview marked 🕒 "planned, no code yet" (M33–M48) is
  **closed** on the tracker with no open issue. A line-by-line read of the code for all 46 marked
  lines (routes, services, models, tests; delegated read-only, verdicts spot-checked) found **41
  fully built, 4 partial, none missing**. The document's own rule is that a shipped milestone's
  markers turn ✅, so they did. The only 🕒 left are the legend, P1's future milestones, and M30,
  which is still open.
- **PARTIAL lines now say what is missing, with an issue each.** These are real product gaps,
  filed in Backlog & Tech-Debt:
  - **#1278** (BUG-INVENTORY-01, high): the back-in-stock waitlist never tells anyone.
    `notifyWaitlistForUnit`, `runWaitlistSweep` and `markWaitlistPurchased` have no production
    caller.
  - **#1279** (BUG-MEMBERSHIP-01, high): an operator cannot grant or revoke a membership.
    `grant.service.ts` has no route.
  - **#1280** (BUG-INVENTORY-02): low-stock and stop-sell thresholds cannot be set by any endpoint.
  - **#1281** (BUG-CATALOG-01, high): a product has only its implicit unit, and no path creates a
    variant. This one is a feature that needs a breakdown first.
- **Overstatements corrected to the code:** record-level ownership applies to content (plus
  reports' and exports' own scope), not to every record; the confirmable timeline covers order,
  case and entry, not "any entity"; "favourites on any entity, reusable for follow" is saved
  content only; filters are declared in code (no per-type panel filters, no engagement filter);
  the operator discount has **no cap**, by D39.1; AI assist is its own actions with a generic
  HTTP-JSON provider, not a step of duplication; notifications are email, SMS, Web Push and the
  inbox, not "email only"; organisations and org-scoped data exist today; per-endpoint tests:
  763 of 763 have a scenario and a test file, 34 write endpoints still lack a round trip, and
  nothing yet refuses a new endpoint without a test (M30, open); response snapshots exist for the
  page payload only.
- **The milestone documents' own status lines:** eleven (M33, M36–M42, M44, M47, M48) still read
  "APPROVED and briefed". Each gains a dated **SHIPPED** line naming its closed count, and the gap
  issues where there are some. The old line stays below it as history.
- `neutrality:check` clean; the milestone-parity and doc-reading tests (5 files, 106) green.

## #1277 — Rotating the session key no longer lifts IP blocks (found in T69.5)

- **The defect, measured in T69.5:** every stored IP-address hash (manual and automatic blocks,
  login-attempt and abuse counters) was an HMAC under `JWT_SECRET`. So rotating the session key,
  the first response to a suspected leak, silently lifted every single-address block. The rows
  stayed, and no address hashed to them any more.
- **The fix:** `src/services/security/address-key.ts` gives addresses a key of their own:
  `address_hash_key`, a DB-stored provisioned secret (`PROVISIONED_SECRETS`, the white-label rule:
  minted per instance, sealed with `ENCRYPTION_KEY`, no env var). The seed provisions it, and an
  older instance mints it on first use. It is read once per process from the **instance** row
  (never the organisation overlay), and a concurrent mint by a second process is retried as a read.
- `recordAbuseFailure` and `createManualBlock` **no longer take a secret**; they resolve the key
  themselves. A caller that could name the key could name the wrong one, and the abuse-control
  test did: it counted with a constant while the gate hashed with `JWT_SECRET`.
  `isBlocked` stays synchronous for the hot path. The gate loads the key with the block snapshot
  (inside the refresh that already queries, only when something is blocked), so a refusal still
  costs no query (T47.3c AC1, green). If the key cannot be read, ranges still match.
- **No dual-key transition, by decision** (recorded on #1277): nothing is installed yet, and the
  development databases with older blocks are rebuilt in M73 T73.6. A permanent second lookup on
  the gate guarding zero instances is not worth its cost.
- T69.5's rotation consequence and runbook now say a `JWT_SECRET` rotation does not touch blocks,
  and the env-provision test pins that. `visitor-salt.service.ts`'s cross-reference is updated.
- Tests: `abuse-control` +2, the 🔴 reproducing one (a manual block made through the API still
  refuses its address after the app is rebuilt with a rotated `JWT_SECRET`, green) and one for the
  key (≥ 32 chars, not the session key, stored sealed, re-read not re-minted). Its stored-hash
  assertions now use the address key, and one asserts the hash is **not** keyed with
  `JWT_SECRET`. `secret-provisioning` pins three provisioned secrets. Sweep: 243 files (settings,
  secrets, sign-in, abuse, IP block), 3 994 tests green after that pin.
- **Sabotage (committed first, restored with `git checkout --`, `sha256sum -c` OK):** the gate
  made to hash with `JWT_SECRET` while writers use the address key → **red** ×6+, the rotation
  test among them; then the discriminating one, `addressHashKey()` made to return `JWT_SECRET`, so
  writer and gate agree again → **red** on exactly the three key-separation assertions (the
  rotation, the separate key, the stored hash not keyed with the session key), 23 others green.

## Gate after M69

`TEST_WORKERS=5 npm run gate` at `50612f93`: **The gate passed — 12 of 12 commands.** 1 168 files,
15 617 tests passed, 11 skipped, 1 128.7 s.

## T70.0 — Building the app is counted (#1148)

- **What it guards:** #1133 doubled `buildApp()` on a green gate; a 15 s timeout in an unrelated
  test found it. `test/contract/boot-cost.test.ts` counts the work instead of timing it, and runs
  in the ordinary suite (AC5).
- **Where it counts:** on the resolver `fast-json-stringify` indexes every schema with, one per
  serializer build. It sits under Fastify's serializer factory, so it sees the whole bucket if
  `buildSerializer` is removed; a counter inside `buildNarrowedSerializer`, which the breakdown
  proposed, would count nothing then and pass. Routes come from an `onRoute` hook added the moment
  `Fastify()` returns (a `vi.mock` of the factory). **No `src/` change.** A self-check proves
  every declared response schema was seen compiled, so a blind instrument cannot pass at zero.
- **🔴 The issue's number was wrong.** #1148 expected "about 49" pairs; that was the number of
  `$ref`s. Measured: **4 735 pairs over 5 490 builds**, 4 177 of them `ErrorResponse`, which every
  error status references. So a bare total would have needed raising with nearly every new route —
  the "pin raised without being read" the issue warns against. The guard therefore has two parts:
  - **exact, never re-pinned:** each build is handed exactly the shared schemas its own schema
    reaches — the narrowing itself, member by member;
  - **pinned:** the total under a ceiling of 4 985 (4 735 + 250, some forty routes), recorded with
    its members per shared schema, so a swap between schemas shows. The pin asserts its members add
    up, and that the headroom outlasts the heaviest single route (30 pairs, `GET /admin/entries/`
    with its `HEAD` twin) — AC4.
- **AC3:** an unreferenced shared schema is replayed through the app's own
  `buildNarrowedSerializer` and compiler on the app's own response schemas: no change. The stock
  selector is the control, and it charges the extra schema to every build.
- **AC6:** routes per prefix pinned by member (110 prefixes, 771 declared routes; Fastify's `HEAD`
  twins not counted), and two prefixes sharing all of either's routes, or at least two, are named
  as one plugin registered twice. One shared route is not enough: `/me/cases` and `/admin/cases`
  mount the same document download, and the rule leaves it alone (a unit test pins that).
- **AC7:** one app build, 2.0–2.2 s against a plain build's 1.9–2.3 s over three runs, plus
  0.17 s for the replay. The file's ~5 s module import is what every app-building file pays.
- The failure messages are driven by hand in five unit tests. `docs/performance-budget.md` links
  the guard from "Naming a shape as a component charges every route that never names it".
- **Sabotage (committed first, restored with `git checkout --`, `sha256sum -c` OK):**
  - `buildSerializer` removed from `src/app.ts` → **red** ×3: _"Serializer builds were handed
    131760 shared schemas, and their own schemas reach 4735"_ and _"Building the app handed
    131760 (route, shared schema) pairs … against a pin of 4985 … 24.00 shared schemas per
    serializer build"_, with each schema's move listed (`Cart: 11 → 5490`).
  - `cartRoutes` registered a second time at `/basket` → **red** ×3:
    `"/basket" and "/cart" serve 8 of the same routes: one route plugin registered under two
prefixes`, and `"/basket": 8 routes under a prefix the pin does not know`. The pair total
    stayed under its ceiling, as it should: eight routes are a legitimate size of change.
- Sweep: `_meta`, unit, harness, contract and `src` suites, 366 files, 4 036 tests green.
- **Caught by `gen:bundles:check`, fixed in the same commit:** the M30 bundle map counts a route
  as "reached" when a test that drives the app names its path. The per-prefix pin names 110
  prefixes, 71 of which read as real list paths (`"/admin/entries"` as `/admin/entries/`), below
  the 100-path walker floor — so a content endpoint went from "reached by nothing" to "reached".
  The guard sends no request. It is now in `CROSS_CUTTING_SWEEPS`
  (`scripts/endpoint-inventory/existing-work.ts`) beside the impersonation denylist, and the map
  is unchanged.

## T70.1 — ADR D-002 and spike S3 (#1160)

- `docs/decisions/D-002-extension-model.md`, in D-001's shape: nine decisions, each naming the task
  that enforces it (T70.2–T70.8, M73 D73.2, M76 T76.1/T76.3–T76.8, M77 T77.4); the customisation
  ladder; the override ladder with who may use each rung and what builds it; what is **not**
  decided (panel OD11, packaging M77, the data layer's details M73, runtime enabling, a finer map);
  every external claim linked, every inference marked (AC1–AC4).
- **Spike S3** (`spike/s3-newsletter-manifest` `1f869b5b`, local, **not merged**): newsletter's
  public and admin groups taken out of both indexes and composed from a hand-written manifest,
  the public one deliberately moved to the end of its block.
  - `openapi.json` **byte-equal** and every generator check green — the inventory writer already
    sorts every key (`scripts/endpoint-inventory/lib.ts`), so **T70.4 ST5 was already done** and
    its AC1 will show no diff at all. The breakdown now says so.
  - #1148 pairs 4 735 → 4 735, per-prefix pin unchanged: composition is free at runtime (AC2).
  - 🔴 **Variant B**, the admin group composed from the root at `/admin/newsletter`: spec
    byte-equal, every generator green, the T70.0 guard green — and **546 of 548** `/admin` routes
    declared under the step-up wall, the two newsletter routes outside it. Read from each route's
    declaring context (the `onRoute` hook's `this`). A scope is an encapsulation context, not a
    prefix; D-002 decision 6, and **T70.4 gains AC10**, a structural check on every `/admin` route.
- **Found by `milestone-tracker-parity`:** the new AC10 left #1163 behind its document. Synced with
  `ac-drift.mjs M70 --fix` (Node 22), mirror regenerated (`build-index.mjs`); `ISSUES.md` also
  picked up the M69 bugs filed this run (#1275–#1282).
- **Corrected while writing:** the breakdown's ladder implied M76 builds interception and
  replacement. It does not: M76's catalogue kinds are slot, event, filter, strategy and
  decoratable, and T76.6 keeps replacement forbidden. D-002 says rungs 5 and 6 are ranked and
  unbuilt, each waiting for a first consumer.
- DoD "owner approval recorded in the status line": D70.1 and D70.2 were approved with the M70
  breakdown (2026-09-28), and the status line says exactly that. The text itself is for the
  owner's read in this MR, not claimed as read.

## T70.2 — `defineModule`, the registry, the manifests and the module table (#1161)

- **`src/modules/`:** `types.ts` (the manifest shape: route groups `{scope, prefix, feature,
plugin}`, workers `{queue, start}`, schedules `{key, queue, install}`, lifecycle, `contributes`
  empty), `define.ts` (`defineModule` / `defineKernel`: snake_case id, `kernel` reserved, labels,
  no self or kernel or duplicate dependency, prefix shape, a `me` group under `/me`; the manifest
  copied and **deep-frozen**, AC6), `registry.ts`, `index.ts` (`KERNEL`, `FIRST_PARTY_MODULES`,
  `MODULES`), and four manifests.
- **One guard implementation, two callers (ST2):** `src/lib/registry/dependency-graph.ts`
  (`indexUniquely`, `assertKnownDependencies`, `assertAcyclic`, `dependencyOrder`). The feature
  registry now calls it with its messages unchanged (its 13 tests green), and a unit test proves
  both print a cycle as `a → b → a` (AC2).
- **The registry (AC1–AC3):** duplicate id names both labels; unknown dependency names module and
  id; a feature, route plugin, queue (by its worker) or schedule (queue + scheduler id) claimed
  twice names both claimants. It also refuses a route gated on a feature its module cannot rely on
  (own, kernel, or a dependency, transitively) and a feature depending on one — both hold today.
- 🔴 **AC3 corrected in the breakdown:** "a route prefix claimed twice" cannot be the rule —
  `/me` is shared by the kernel, commerce and engagement, `/content` by content and engagement,
  `/webhooks` by the kernel and commerce. The rule is one **plugin** in two groups: the same
  routes registered twice. `M70-module-contract.md` says so, and #1161 is synced (`ac-drift`).
- **The manifests (ST3), D70.1's inventory:** kernel 67 route groups · 12 workers · 6 schedules ·
  14 features; content 22 · 4 · 3 · 6; commerce 38 · 7 · 9 · 6; engagement 16 · 0 · 0 · 6 —
  143 groups (60 public + 83 admin; the `/admin` plugin itself is the kernel's scope), 23 workers,
  18 schedules, 32 features. Owner decisions a reviewer should read in `docs/modules.md`:
  `content-revalidation` and `content-translation` are the **kernel's** (kernel services —
  settings, media, i18n — enqueue them, and a kernel must not queue a job nobody consumes);
  membership and downloads are commerce's; price sampling and watchlist alerts are commerce
  schedules on the kernel's reminder queue; reports, exports and the dashboard are kernel screens
  that read commerce (T70.8's concern); divisions (geography) kernel; `/admin/links` (redirects,
  not-found) content.
- **AC4, by object, not by name:** `test/unit/module-manifests.test.ts` parses both route indexes
  and `worker.ts`, loads each registered plugin and worker starter, and requires each owned exactly
  once with the same scope, prefix and gate; each worker's queue must be the one its file consumes;
  each schedule's `install` is run against stand-ins and must call the same scheduler with the same
  interval constant `worker.ts` passes. Every parser is checked against a raw count of what it
  parses, so a parser that matched nothing cannot pass.
- **AC5:** `npm run gen:modules` writes the table between markers in `docs/modules.md` (Prettier
  applied, the prose around it kept); `gen:modules:check` is a new step in the gate's generators
  group — **the gate is 13 commands now**. The renderer and the splice have their own unit tests.
- **Sabotage (committed first, restored with `git checkout --`, `sha256sum -c` OK):**
  - the invoice-render worker dropped from commerce's manifest → **red**:
    `startInvoiceRenderWorker is owned 0 times`, and `gen:modules:check`: _docs/modules.md is out
    of date_;
  - `cartRoutes` claimed by engagement at `/basket` as well → the manifests refuse to load:
    `Route plugin cartRoutes is claimed twice: by "commerce" (public /cart) and by "engagement"
(public /basket)`.
- Sweep: `_meta`, unit, harness, contract and `src`, 369 files, 4 066 tests green; build,
  bundles, neutrality green.

## T70.3 — `QUARKINO_MODULES`, validated at boot (#1162)

- `src/modules/selection.ts`: `resolveModuleSelection(raw)` (the variable) and
  `selectModules(choice)` (code: `"all"` or ids), one set of rules, each refusal carrying its fix
  in the source's own words (`set QUARKINO_MODULES=…` / `pass modules: […]`).
  - unset → every first-party module (AC1); `content,commerce` → exactly those, kernel implicit
    (AC2); order is always dependency order, however it was written;
  - `commerce` → _commerce requires content — set QUARKINO_MODULES=content,commerce_; never added
    silently; with two levels missing, the suggestion is the whole closure (AC3);
  - `content,shop` → names `shop` and lists `commerce, content, engagement` (AC4);
  - `" Content , content "` ≡ `content`, empty items dropped (AC5);
  - **decided here:** set-but-empty (`""`, `" , "`) is refused, not read as "nothing" and not as
    "everything" — an unset host variable interpolated into a compose file arrives exactly like
    that; naming `kernel` is refused (it is always present).
- `buildApp(options: { modules? })` resolves **before** `Fastify()`, so an unbootable selection
  builds nothing, and writes `modules=[…]` on the app's own logger (`logModuleSelection`, AC7).
  `worker.ts` calls the same resolver and writes the same line. **The worker half of AC7 is
  asserted in T70.5**, which makes the worker importable without starting 23 workers (its AC5).
- **AC6:** `vitest.config.ts` scrubs the install-time variables (`INSTALL_TIME_VARIABLES` in
  `test/setup/hermetic-env.ts`) before any worker is forked. `hermetic-install-env.test.ts` plants
  `QUARKINO_MODULES=content`, evaluates the config itself, and requires it gone.
- `.env.example` documents the variable, the restart-both rule and `quarkino upgrade` (M74;
  stated as not existing yet); `docs/production-checklist.md` gains the row.
- Tests: 12 resolver unit tests, 3 setup tests, 4 boot tests (the explicit set, the refusal, the
  variable read when no set is passed). Sweep: `_meta`, unit, harness, contract, **integration**
  and `src` — 923 files, 9 285 tests green; typecheck (four tsconfigs) green.
- **Sabotage (committed first, restored with `git checkout --`, `sha256sum -c` OK):** the scrub
  call removed from `vitest.config.ts` → red, _expected 'content' to be undefined_; the
  dependency check removed → red ×4 (AC3 in both the resolver and the boot test).

## T70.4 — Routes and lifecycles composed from the manifests (#1163)

Two commits, as ST2 asks: `87a59019` moves the 61 `public` and `me` groups, `1a5b44e8` the 83
`admin` ones. Between them, `47bf2f70` fixes a flake the first gate found.

- **`src/modules/compose.ts`** (new): `groupsOf(selection)` is the kernel's groups, then each enabled
  module's, in dependency order. `registerGroup` puts each group in a context of its own, as the
  indexes did, behind its `featureGated` gate when it has one. An `onRoute` hook records which group
  declared each route (`groupOfRoute`), which is what every test below attributes routes by.
  `composeLifecycles` runs each enabled unit's `onReady`/`onClose` on the app's own hooks.
- **`src/routes/index.ts`**: the root groups, then `adminScope(adminGroups)` at `/admin`.
  **`src/routes/admin/index.ts`** is now `adminScope(groups)`: the one `/admin` context, with the
  step-up `preHandler` added before any group registers **inside** it (D-002 decision 6). The
  comment each group carried in the indexes moved onto its manifest entry. The capability-tier
  headers did not move, because the manifests group by module and a header would sit above a group
  that is no longer the first of its tier.
- **Lifecycle (ST3):** content's manifest owns the two SEO flushers (`onReady` starts, `onClose`
  stops, kept per app in a `WeakMap`). The two lines in `buildApp` are gone.
- **Generators (ST4, AC7):** `gen-endpoint-inventory`, `gen-bundles`, `bounds-baseline`, `bench`
  and `bench-all` call `buildApp({ modules: "all" })`. `scripts-build-every-module.test.ts` runs
  `gen-endpoint-inventory --check` with `QUARKINO_MODULES=content` and requires it green.

**Acceptance criteria**

| AC  | Evidence                                                                                                                                                                                                                                                                                                                                                                           |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `docs/endpoints/` regenerated from the tree is byte-equal to `d8fd5406`, the commit before T70.4 (`openapi.json` sha256 `6c3a15c0…`). **Not to `main`:** M69 changed three strings in it on purpose (T69.4), so "equal to main's" would be false for a reason that is not T70.4's.                                                                                                 |
| 2   | `module-composition.test.ts`: with `content` alone, `app.swagger()` holds exactly the full app's paths that a kernel or content route serves. The members come from the manifests via `groupOfRoute`, not from a list. More than 100 paths drop out.                                                                                                                               |
| 3   | Six disabled paths, each checked to be a real route of the full app, answer exactly as a path no module declared: status, every header but `date`, and body. They include `/admin/orders/`, a `POST`, and `/content/…/reviews`, under a prefix content still serves.                                                                                                               |
| 4   | Content's flushers start on `ready` and stop on `close` (counted through wrapped starters). With a probe module and **no content at all**, they never start. That is the only way to run without content, because every first-party module depends on it.                                                                                                                          |
| 5   | `boot-cost.test.ts`: `SERIALIZER_PAIRS` unchanged. New `ROUTES_BY_MODULE` = kernel 304, content 166, commerce 224, engagement 70, `(plugin)` 7, summing to the 771 of `ROUTES_BY_PREFIX` (asserted).                                                                                                                                                                               |
| 6   | No `buildApp()` caller was edited. The 1 178-file suite is green with the default selection.                                                                                                                                                                                                                                                                                       |
| 7   | See ST4.                                                                                                                                                                                                                                                                                                                                                                           |
| 8   | 🔒 With `content` alone, `hasRoute` is false for every commerce and engagement route (so no guard, hook or rate-limit tier of theirs exists). None of their plugin names (more than 40, asserted) appears anywhere in `printPlugins()`. The root context's hooks, by type and name, and its decorators equal the full app's.                                                       |
| 9   | The root plugins register in the order the AC lists, from `printPlugins()`, with `registerRoutes` last. The abuse gate and the impersonation denylist are root hooks, not plugins, and sit in the hook list AC8 compares.                                                                                                                                                          |
| 10  | 🔒 `test/contract/admin-scope.test.ts`: every `/admin` route's **declaring context** (`this` in `onRoute`) carries the step-up guard among its own `preHandler` hooks, recognised by identity (`buildStepUpGuard` is wrapped and every guard it builds is recorded). Exactly one guard is built. Nothing outside `/admin` has it. Every `/admin` path the spec publishes was seen. |

**Found on the way**

- The first gate (after `87a59019`) failed at `test`, twice, and neither failure was noise:
  - `storefront-reads.test.ts` read its corpus by parsing `src/routes/index.ts`, and found almost
    nothing. Its floors (`> 80` routes) caught that, instead of the guard passing on an empty
    corpus. `entry-subresource-parent.test.ts` read `src/routes/admin/index.ts` the same way and
    would have followed after the admin move. Both now read the manifests through one shared parse,
    `test/endpoint/_meta/manifest-groups.ts`, which throws, naming the manifest, if it matches fewer
    entries than the manifest has `scope:` keys.
  - `collection-constraints.test.ts` compared positions from a `findMany` with no `ORDER BY`, and
    Postgres returned `[2, 1]` after a cascade. It now orders them (`47bf2f70`).
  - Both failing files were re-run green before commit B. The full gate after B is the green one
    below.
- 🔴 **`onRoute` fires once for a `/` route under a prefix, with the URL without the slash**, while
  the spec publishes it with the slash. A `GET` only appeared to match because its `HEAD` twin
  carries the slashed form. A `POST`-only one (`/admin/i18n/bulk-translate/`) did not match. Any
  comparison of recorded routes to spec paths must normalise the trailing slash.
- `src/app.ts`: the empty-body comment had drifted away from its hook, and the context-close
  comment was there twice (since #669). Both put right.

**Sabotage** (on committed code, restored with `git checkout --`, `sha256sum -c` OK):

- One admin group registered a second time at `/admin/campaigns-copy` (the DoD's): T70.0 red ×4,
  naming both prefixes.
- The newsletter's admin group registered **beside** the `/admin` context (spike S3's shape): only
  `admin-scope.test.ts` red, listing its four unwalled routes. `boot-cost` stays green, as it did in
  the spike.
- Composition ignoring the selection: `module-composition.test.ts` red ×11.
- `onClose` never registered: red, `stopped: 0`.
- A manifest entry written `{ plugin, scope, prefix }`: both meta tests throw, _parsed 21 of its 22
  route groups_.

**Gate after `1a5b44e8`: passed, 13 of 13 commands, 15 703 tests (1 178 files), 11 skipped.**

## T70.5 — The worker starts what its modules declare (#1164)

- **`src/worker/start.ts`** (new): `startWorker({ modules, log })` resolves the selection with the
  API's resolver and writes the same `modules=[…]` line. It then **removes the job schedulers of
  every disabled module**, before anything starts, so a Redis failure refuses the boot instead of
  leaving a half-applied selection. After that it starts the kernel's workers and each enabled
  module's, installs their schedules, and returns `{ selection, workers, close() }`.
- **`src/worker.ts`** is `main()`: the env checks, `startWorker()`, and the signal handlers. It runs
  only when the file is the process's entrypoint (`process.argv[1]`, the idiom
  `scripts/gitlab/closes-audit.mjs` already uses), so importing it starts nothing (AC5). The six
  comments that explained a schedule's cadence moved onto their manifest entries.
- **`unscheduleJob(queue, key)`** (`src/lib/queue/queues.ts`): one function, not eighteen
  `unschedule…`. The manifest already names both halves of a scheduler's identity (ST2 deviation,
  recorded in the breakdown). `defineQueue` keeps a name → queue map for it.
- **`ModuleSelection.disabled`**: the core's modules the instance does not run.
- **Queue ownership** is not written into `queue-names.ts` as the target suggested. The manifests
  are the one record the worker obeys, `docs/modules.md` lists it per module, and a comment would be
  a second copy free to disagree. The file says so and points there.

**Acceptance criteria**

| AC  | Evidence (`test/integration/worker-start.test.ts`: BullMQ's `Worker` replaced by a stand-in, its `Queue` real, on the suite's per-worker Redis logical database)                                                                                     |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | With every module: exactly the 23 queues `worker.ts` consumed before (pinned by name) and exactly its 18 job schedulers, each read back from Redis with the interval constant it had.                                                                |
| 2   | With `content` alone: no commerce worker is built, and its nine schedulers, including the two that ride the kernel's reminder queue, are **present before and absent after**. The kernel's own reminder scheduler, on that same queue, is untouched. |
| 3   | Content alone, then content + commerce: `exchange-rate` is absent, then back.                                                                                                                                                                        |
| 4   | `close()` closes every worker it built. The handle holds exactly those, and a disabled module's were never constructed.                                                                                                                              |
| 5   | `import "../../src/worker.js"` exposes `main` and builds no worker.                                                                                                                                                                                  |
| 6   | `test/unit/queue-names.test.ts` pins all 23 strings.                                                                                                                                                                                                 |

T70.3's deferred AC7, the worker half, is asserted here too: the boot line on the handed logger.

**Deviation from the test notes.** They point at `test/helpers/redis-double.ts`, which is the
**cache** stand-in and cannot run BullMQ's Lua. The suite already gives every worker a real Redis
logical database (`notify-real-queue.test.ts` relies on it), and a scheduler's presence in the real
store is the stronger evidence.

**What changed in the manifest test.** `module-manifests.test.ts` used to hold the manifests to
`worker.ts`'s own lists, which no longer exist. It now holds each entry to the code under it:

- every `start…Worker` exported from `src/lib/queue/workers/` is owned exactly once, and builds its
  `Worker` on the queue its entry names, run against a stand-in;
- every job scheduler in `queues.ts` is installed by exactly one manifest schedule, on the key and
  queue that entry declares, at an `*_INTERVAL_MS` constant;
- both parses are checked against a raw count of what they parse.

That second check is what makes `unscheduleJob` trustworthy: an entry naming a scheduler other than
the one its `install` writes would leave the real one enqueuing.

**Sabotage** (on committed code, restored with `git checkout --`, `sha256sum -c` OK):

- The removal loop taken out of `startWorker`: AC2 and AC3 red. AC3 was green the first time,
  because it began from an empty Redis where "absent" proves nothing. It now starts from a full
  install, which is what made it go red.
- Commerce's `exchange-rate` entry declaring key `exchange-rates`: the manifest test red, _"commerce"
  declares exchange-rate/exchange-rates, and its install writes exchange-rate/exchange-rate_. AC2
  and AC3 also red, since the real scheduler survives the removal.
- The entrypoint check made always true: AC5 red, with workers built on import.

**Verification:** typecheck (four tsconfigs), lint, build, every generator check, and a targeted
sweep (unit, `_meta`, contract, harness, and the 377 integration files that touch queues, the worker
or the module selection): 670 files, 6 480 tests green. The built `dist/worker.js` run as the
entrypoint with an empty environment fails fast, _Missing required environment variable:
DATABASE_URL_ (exit 1), and imported it exposes `main` and does nothing. `tsx src/worker.ts`
behaves the same.

## T70.6 — A disabled module's features vanish (#1165)

**The design question.** The feature registry was one process-wide object. The module selection
belongs to an **app**, and one process can hold several with different modules: the suite does,
and `module-composition.test.ts` builds three. A process-wide "active modules" set by `buildApp`
would mean "the last app built wins", so one app's requests would answer with another's features.
So which features exist is resolved **where the code runs**:

- in a request: the answering app's own (`setRequestFeatures` in `buildApp`'s first hook). This is
  a new field of the request context, argued for in that file's own terms: the answer depends on
  the app, and only the request knows which app it came through;
- outside any request (a job, a timer, a boot hook): the process's composition, which `buildApp`
  and `startWorker` install (`installProcessFeatures`); a production process holds exactly one;
- with nothing composed (a script, a unit test calling a service): every feature the core has,
  which is the same as every module enabled.

`src/services/features/installed.ts` is that resolution. `registry.ts` answers every lookup
(`getFeature`, `hasFeature`, `allFeatures`, `dependentsOf`, …) from it, one checked registry per
installed list. `ModuleSelection` gains `features`.

**Two consequences, both deliberate.**

- A feature of a module that is off is **`false` in `getFeatureStates()`, not missing**. The
  navigation, bulk actions and admin search test `states[key] !== false`, and a missing key would
  read as on: the checkout's menu item on a site with no shop. It is missing from every list and
  from `isFeatureEnabled`.
- **The feature cache now holds the stored rows, not the resolved map** (key `features:v2:stored`).
  It is shared by every app and process on the Redis, and a map resolved by an app without commerce
  would have read as "every commerce feature off" to one with it. The function names keep "states",
  so the twenty-odd doubles that stub them by name did not change.

**Acceptance criteria** (`test/integration/module-features.test.ts`: two apps in one process, the
real feature cache on the suite's Redis)

| AC  | Evidence                                                                                                                                                                                                                                      |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | With `content` alone, `GET /admin/features` lists none of the twelve (taken from the manifests and checked against the AC's own list). With every module, all twelve. Each app is asked through its own requests, before and after the other. |
| 2   | `PATCH /admin/features/checkout` with content alone: 404 with the same error code as `no_such_feature`, and no row written.                                                                                                                   |
| 3   | `wallet` turned off with every module. Content alone neither lists it nor lets a bulk toggle touch the row. Every module again: still off.                                                                                                    |
| 4   | Inside a content-only context, `isFeatureEnabled("checkout")` is `false`, `assertFeatureEnabled` rejects with 404 (not a 500), and all twelve read `false` in the state map.                                                                  |
| —   | `GET /config` advertises none of them with content alone. The shared cache, filled by content alone first, still answers `catalog` and `cart` on for every module.                                                                            |

**Sabotage** (on committed code, restored with `git checkout --`, `sha256sum -c` OK):

- `buildApp` no longer puts its features on the request: red ×4. Each app then answered with the
  process default, which is the app built last, so the every-module app lost commerce.
- Absent features left out of the state map instead of `false`: AC4 red.
- The cache back to holding the resolved map: red ×3, including the shared-cache case.

**Gate after this commit: passed, 13 of 13 commands, 15 719 tests (1 181 files), 11 skipped.**

## T70.7 — The newsletter moves into its module (#1166)

The first domain in the module layout: `src/modules/engagement/newsletter/{routes,controllers,
services,schemas,repositories}`, nine files, the same exports. Models are `schemas/` there. Its
notification events stay in the kernel's event registry
(`src/services/notifications/events/newsletter.events.ts`): moving them means the registry takes
contributions from modules, which is M72's.

**Two commits, as AC3 asks.** `4aa06ff4` is the nine renames and nothing else (0 insertions, 0
deletions, every rename 100%). **It does not build on its own: skip it when bisecting.** This commit
fixes the imports that cross the move and the guards.

I first did it as one building commit, keeping bisect intact, and measured the renames: 84–95%
similar, except `newsletter.types.ts` at **exactly 50%**. It is six lines, and one changed import
halves its similarity, landing it on git's default rename threshold, so `--follow` would have been
luck. M77's mass moves will meet many files that small, so the letter of AC3 is the right rule.
`git log --follow` on every moved file now reaches its first commit (`65bc1908` or `d519061b`), 3 to
13 commits each.

**AC1.** `docs/endpoints/` is byte-equal to `920eda3f`, the commit before the move. The six newsletter
test files (63 tests) pass with only their import paths changed.

**AC2: every path-based guard, and what it needed.** This list is the input M77 needs for mass
moves. The fix is one helper, `test/helpers/source-layers.ts`: `layerDirs`, `layerGlobs`,
`layerOf` and `inLayer` answer for both layouts. Every guard below asks it instead of naming
`src/<layer>`.

| Guard                                                                                         | Read the layer as                                  | Now                                                            |
| --------------------------------------------------------------------------------------------- | -------------------------------------------------- | -------------------------------------------------------------- |
| `_meta/error-reach.ts` `routeRegistrations` (feeds storefront-reads, operator-reach and more) | walk `src/routes`                                  | `layerDirs("routes")`                                          |
| `_meta/response-envelope-census`                                                              | walk `src/routes`, `src/models`                    | `layerDirs`                                                    |
| `_meta/list-contract-resolved`                                                                | walk `src/routes`                                  | `layerDirs`                                                    |
| `_meta/schema-index.ts` `indexSchemas` (feeds list-filter-contract, list-pagination-contract) | walk `src/models`                                  | `layerDirs("models")`                                          |
| `_meta/list-pagination-contract`                                                              | walk `src/routes`                                  | `layerDirs`                                                    |
| `_meta/list-filter-contract`                                                                  | walk `src/routes`, `src/controllers`               | `layerDirs`                                                    |
| `_meta/request-schema-strictness`                                                             | walk `src/models`                                  | `layerDirs`                                                    |
| `_meta/narrowing-parameter`                                                                   | `startsWith("src/repositories/")`, `…controllers/` | `inLayer`                                                      |
| `_meta/gate-matches-reach`                                                                    | `startsWith("src/routes/")`                        | `inLayer`                                                      |
| `_meta/cache-invalidation-sites`                                                              | `startsWith` repositories / services ×5            | `inLayer`                                                      |
| `_meta/named-reference-answers`                                                               | `startsWith("src/services/")`                      | `inLayer`                                                      |
| `_meta/conditional-deletes`                                                                   | a floor on `src/repositories/`                     | `inLayer`                                                      |
| `_meta/catalogue-refusals`                                                                    | glob `src/services/**`                             | `layerGlobs`                                                   |
| `_meta/nested-path-scoping`                                                                   | globs `src/routes/**`, `src/controllers/**`        | `layerGlobs`                                                   |
| `_meta/spec-disable-lists`                                                                    | `git ls-files src/services/**`                     | `layerGlobs`                                                   |
| `_meta/operator-reach`                                                                        | admin routes = `src/routes/admin/`                 | also: mounted under `/admin` by a manifest (`adminRouteFiles`) |
| `unit/permission-reachability`                                                                | walk `src/routes`                                  | `layerDirs`                                                    |
| `unit/assist-registry`                                                                        | walk `src/routes`                                  | `layerDirs`                                                    |
| `unit/list-date-calendar`                                                                     | walk `src/models`                                  | `layerDirs`                                                    |
| `_meta/exports-are-audited`                                                                   | names the admin controller's path                  | the new path                                                   |
| `scripts/endpoint-inventory/bundle-map.ts`                                                    | names both route files                             | the new paths (bundle doc regenerated)                         |

Not changed, with reason: `key-collision-answers`, `transition-actor-sites`,
`audit-rows-are-attributable`, `unit/onboarding-locale-path` and `endpoint/inventory/verification`
name specific files of other domains. `scripts/test-impacted.ts` and every `sourceFiles()` walk all
of `src/`. `scripts/make-definition.ts` writes new definitions in the classic layout, which stays
valid.

`test/endpoint/_meta/source-layers.test.ts` holds the helper to the tree:

- every route file a manifest mounts is found by the routes walk;
- every file of a moved domain sits in one of the five layer folders, since a file anywhere else
  would be invisible to every guard;
- both layouts classify.

**Sabotage** (on committed code, restored with `git checkout --`, `sha256sum -c` OK). Both results
are the finding:

- `routeRegistrations` pointed back at `src/routes` alone (the old path, AC2's required sabotage):
  red, and only in `storefront-reads`, _POST /newsletter/subscribe: no such public route_. One of 88
  meta files noticed. Every other consumer of the walk passed over a smaller population.
- The helper itself made blind to moved domains: of the nineteen guards in the table that derive
  their population from a layer (the last two rows only name paths), **one failed on its own**,
  `list-contract-resolved`, and one more through a consumer, `storefront-reads` via
  `routeRegistrations`. **The other seventeen stayed green over a population missing the
  newsletter.** The new `source-layers.test.ts` failed twice, and it is the check that now stands
  for all of them. A mass move in M77 without it would have been green and blind.

**Found in passing:** the kernel's `src/services/notifications/consent.ts` imports the newsletter's
**repository** directly, a kernel-to-engagement reach below the service layer. It works because
engagement is present whenever the unsubscribe link is built, but it is exactly the edge M76's
enforced boundaries will refuse, so it is recorded here for M76 and not rewired now.

**Gate after this commit: passed, 13 of 13 commands, 15 722 tests (1 182 files), 11 skipped.**

## T70.8 — A module from outside the core, and each first-party one disabled (#1167)

`test/fixtures/modules/sample/module.ts` is a module that is **not in `src/`**, and nothing in the
core names it. It declares:

- a public route behind its own feature (`sample_ping`);
- an admin route inside the kernel's `/admin` scope;
- a worker on a queue of its own (`sample-probe`, not in `QueueName`);
- a schedule on that queue;
- an `onReady` hook.

`buildApp({ modules: [...firstParty, sampleModule] })` and the same for `startWorker` are all it
takes. `docs/modules.md` (T70.9) points at it as the template.

**Changed to make that true:** a manifest's `queue` was typed as one of the core's 23 names, so a
module from outside could not own a queue. It is now `QueueId` (a core name or a module's own), and
`unscheduleJob` builds a queue for a name the core does not define, on first use, like every other.

**Acceptance criteria** (`test/contract/modules.test.ts`)

| AC  | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Both sample paths are in `app.swagger()`. `GET /sample/ping` answers `{ data: { pong: true } }`. The admin route answers 401 anonymously and 200 to an operator. The tiers are `public-unauthenticated` and `authenticated-read`, the ones they derive. Turning `sample_ping` off makes the public route 404. An app without the sample answers a toggle of `sample_ping` as an unknown key.                                                                                                                                                                                                                                                          |
| 2   | `startWorker` with the sample: its real BullMQ worker **consumes a job the test enqueues**, and `sample-sweep` is installed in Redis. The core's workers are stand-ins, so no core job runs.                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 3   | Commerce, engagement and content each disabled in turn. Content can only be disabled by selecting the kernel alone, and the sample stands in as the one module that selection must name. (a) The dashboard, every registered widget, the navigation, search, and the bulk menu of every admin resource: 48 requests each, **no 5xx**, and the dashboard, navigation and search answer 200. A disabled module's widgets answer 404; `commerce.wallet` answers 404 everywhere because `wallet` is off by default. (b) The worker starts. (c) Every remaining unit declares exactly the routes it does with every module, which the boot-cost pin holds. |
| 4   | The rate-limit policy walk (`untieredEndpoints`, `misderivedTiers`, now shared in `test/helpers/rate-limit-walk.ts` with `rate-limit-policy.test.ts`) runs over the composed app, and both sample endpoints are in it.                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 5   | An app without the sample never runs its `onReady`. One with it does, once.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

**Sabotage** (on committed code, restored with `git checkout --`, `sha256sum -c` OK):

- The DoD's: the tier hook skipping the sample's paths, a route the derivation never places. AC4
  and AC1 went red, both endpoints stamped with no tier. The core's own policy walk stayed green,
  because the sample is not in it, which is exactly why the walk now also runs over a composed
  app.
- Module `onReady` hooks never run: AC5 red.

**Stated limit, filed as #1283 (M74).** The worker removes a disabled module's schedulers by its
manifest. A module the build **no longer contains** has no manifest to say so: a project module
removed in M77, or a scheduler key a release renamed. Its schedulers keep enqueuing. The obvious
reconcile, "remove every scheduler no enabled module declares", would delete schedules an operator
creates at runtime once scheduled reports and exports become that kind of thing. So the fix is a
record of what each install and upgrade installed, which is M74 T74.8's upgrade history. Recorded
in the M74 breakdown under "Found during implementation".

## T70.9 — `docs/modules.md`: the one page (#1168)

The owner's condition for M70 was that no developer should need more than one page to understand
what was done. `docs/modules.md` is that page, in 196 lines:

- what the kernel is and what a module is, and why a module is not a feature;
- how an instance chooses its modules (`QUARKINO_MODULES`, the refusals, restart, `quarkino upgrade`);
- the generated summary of what each unit owns;
- **adding a module in six steps**, with the sample fixture as the template;
- the four rules;
- what is not possible yet, and which milestone brings it (M71, M72, M74 #1283, M76, M77).

**The generated table had to move out of the page.** T70.2 generated every route group, worker and
schedule into `docs/modules.md`: 272 lines on their own, over the 250 AC2 allows before a word of
prose. `gen:modules` now writes two files. The page keeps the summary between its markers, and
`docs/modules-inventory.md` carries the whole inventory, generated end to end. `gen:modules:check`
owns both and names whichever is stale.

**Acceptance criteria**

| AC  | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Done once, below. `test/fixtures/modules/notes/module.ts` was written from the page alone, with the sample as the template: a public route behind its own feature, a `me` route and an admin route, depending on `content`. `test/contract/modules-page.test.ts` is step 6 as the page writes it, `buildApp({ modules: ["content", notesModule] })`. The three routes are published and served; the account and admin routes answer 401 anonymously and the admin one 200 to an operator; the public route answers 404 with its feature off; without `content` the app refuses to build with `notes requires content — pass modules: ["content", "notes"]`; and commerce and engagement stay out. It passed on the first run. |
| 2   | `test/unit/gen-modules.test.ts` holds the page under 250 lines, and its generated block to one pair of markers. `gen:modules:check` owns what is between them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

<details><summary>AC1: the module written from the page (<code>test/fixtures/modules/notes/module.ts</code>, new)</summary>

```ts
import type { FastifyInstance } from "fastify";
import { defineModule } from "../../../../src/modules/define.js";
import { defineFeature } from "../../../../src/services/features/define.js";
import { errorRef } from "../../../../src/models/common.schemas.js";

/**
 * A module written from `docs/modules.md` alone (M70 T70.9 AC1): the six
 * steps, followed once, with the sample fixture as the template and no other
 * page read. It has a public route behind its own feature, an account route
 * and an admin route; it has no jobs, so steps 4 and 5 add nothing.
 * `test/contract/modules-page.test.ts` boots it.
 */

const NOTES = [{ id: "welcome", text: "Composed from the page." }];

const noteList = {
  type: "object",
  required: ["data"],
  properties: {
    data: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "text"],
        properties: { id: { type: "string" }, text: { type: "string" } },
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
} as const;

// Step 3: ordinary Fastify plugins, one per scope.
async function notesPublicRoutes(fastify: FastifyInstance) {
  fastify.get(
    "/",
    {
      schema: {
        tags: ["notes"],
        summary: "List the published notes",
        operationId: "listNotes",
        response: { 200: noteList, 404: errorRef },
      },
    },
    async () => ({ data: NOTES }),
  );
}

async function notesMeRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);
  fastify.get(
    "/",
    {
      schema: {
        tags: ["notes"],
        summary: "List the notes the signed-in account pinned",
        operationId: "listMyNotes",
        security: [{ cookieAuth: [] }],
        response: { 200: noteList, 401: errorRef },
      },
    },
    async () => ({ data: [] }),
  );
}

async function notesAdminRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  fastify.get(
    "/",
    {
      onRequest: fastify.requirePermission("features.list"),
      schema: {
        tags: ["notes"],
        summary: "List every note, for an operator",
        operationId: "adminListNotes",
        security: [{ cookieAuth: [] }],
        response: { 200: noteList, 401: errorRef, 403: errorRef },
      },
    },
    async () => ({ data: NOTES }),
  );
}

// Steps 1 to 3: the manifest, its feature, its groups.
export const notesModule = defineModule({
  id: "notes",
  label: "Notes",
  description: "Short notes an operator publishes.",
  dependsOn: ["content"],
  features: [
    defineFeature({
      key: "notes",
      label: "Notes",
      description: "The public list of notes.",
      group: "content",
      defaultEnabled: true,
    }),
  ],
  routes: [
    { scope: "public", prefix: "/notes", feature: "notes", plugin: notesPublicRoutes },
    { scope: "me", prefix: "/me/notes", plugin: notesMeRoutes },
    { scope: "admin", prefix: "/notes", plugin: notesAdminRoutes },
  ],
});
```

</details>

**Found by this task, fixed in it.** Running every meta test before this commit, the test-doubles
guard (#664) failed on T70.8's sample fixture: any test file that names `createRedisConnection`
is read as a hand-rolled Redis double. The sample is not one. Its worker and schedule open the
real connection, as a core worker does, and its test asserts the job is really consumed. It is
declared in `DECLARED_PARTIAL_DOUBLES` with that reason, the way `readiness-bounded.test.ts` is.
T70.8's targeted runs did not include that guard, so the next full gate would have been the first
to see it.

**Sabotage** (on committed code, restored with `git checkout --`, `sha256sum -c` OK):

- The page's block renders the whole inventory again: the "carries none of it" test went red, and
  after `gen:modules` the page was 452 lines and the length and marker tests went red too.
- A hand edit inside the page's generated block, and another in the inventory:
  `gen:modules:check` named each file.
- `selectModules` adding a missing dependency silently: the walkthrough's refusal test went red.

**DoD:** the owner reads the page in this merge request.

## IDEA-70.1 and IDEA-70.2 — decided (#1169, #1170)

- **IDEA-70.1, `GET /admin/system/modules`: folded into M74 T74.5 (#1217), and closed.** T74.5
  already plans `GET /admin/system/info` with the enabled modules, behind the developer tier. Its
  AC1 now also lists each module's feature keys, and the issue was re-synced (`ac-drift M74`).
  A second endpoint would either serve the same fact from a second place, or settle early and
  elsewhere how much of an instance's composition a non-developer admin may see, which is the
  fingerprinting question T74.5 exists to answer. Operators already have `GET /admin/features`,
  which since T70.6 lists only the installed modules' features.
- **IDEA-70.2, one built app per test worker: deferred until after M72, with its precondition
  measured.** The module selection is not what blocks it. Sharing an app across files needs
  Vitest's `isolate: false`, where "files in the same worker share the environment and module
  state" ([Vitest](https://vitest.dev/guide/improving-performance)). 539 of the 575 app-building
  files call `vi.mock`: the queue double in 531, `notify` in 245. An app built under one file's
  mocks and reused by another would make the second file's mocks silently not apply. The way in
  is to move those two doubles into a global setup, then run the files that mock nothing else as
  their own project without isolation. Both issues carry the reasoning.

## Gate after M70

**Passed, 13 of 13 commands, 15 746 tests (1 184 files), 11 skipped**, at `3e3294f5`.

## A NUL byte in the seed, and the rule that could not see it (found in T71.1)

`prisma/seed/field-claims.ts` wrote a map-key separator as a raw NUL byte. `grep` reads such a file
as binary, so a sweep of the seed's exported functions listed **none** in it while T71.1 was
listing exactly those. It is now the escape `\u0000`, which is the same string at runtime.

A rule against this already existed (#1099, wave 8), in `message-params-bound.test.ts`. It read
`src/` only, because it lived beside a registry that reads `src/`. It now has its own file,
`test/endpoint/_meta/text-files.test.ts`:

- It reads every file `git ls-files` lists, comments included.
- It skips the binary formats by extension.
- It reads the one deliberately Latin-1 import fixture in its own encoding, declared with the
  reason.
- It asserts its reach: more than 5 000 files, and at least one under each of `src/`,
  `prisma/seed/`, `prisma/migrations/`, `scripts/`, `test/` and `docs/`.

A scan of all 5 611 tracked files found this one byte and nothing else.

**Sabotage** (on committed code, restored with `git checkout --`, `sha256sum -c` OK): the NUL put
back in the seed, and a `0x01` put into `docs/modules.md`. One run named both files and their
bytes.

## T71.1 — ADR D-003 and the seed inventory (#1172)

`docs/decisions/D-003-data-lifecycle.md` records D71.1 to D71.5 and classifies **every row the
install writes today**:

- 49 seed steps: 30 reference, 17 recipe, 7 bootstrap (a row may carry several layers).
- 101 migration statements that write rows: 75 backfill, 24 reference, 2 bootstrap.

Every reference row names its stable key and which fields `converge` and which are `default`.
Every backfill row says why a fresh database needs nothing from it, which is the list M73 needs
before it drops the statements.

**The lists come from the code, not from reading.** `scripts/data-lifecycle/inventory.ts` lists:

- the seed steps: every function `seedInstance()` awaits, resolved to its file through the imports,
  and every function exported from `prisma/seed/*.ts`;
- the migration statements: split on `;` outside comments, quotes and dollar-quoted bodies.

`npm run data:inventory` prints both lists against the appendix, and
`test/unit/data-lifecycle-inventory.test.ts` fails when they disagree. T71.5 reuses the lists.

```text
Migration statements that write rows: 101 in 59 migrations (5 DELETE, 2 DO, 47 INSERT, 45 UPDATE, 2 WITH)
Seed steps: 49 in the code, 49 in the appendix
  by layer: 7 bootstrap, 17 recipe, 30 reference
Migration statements: 101 in the code, 101 in the appendix
  by layer: 75 backfill, 2 bootstrap, 24 reference

docs/decisions/D-003-data-lifecycle.md classifies everything the install writes.
```

**Acceptance criteria** (`test/unit/data-lifecycle-inventory.test.ts`)

| AC  | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Every seed step appears exactly once. The walk's reach is asserted (at least 45 steps, including `seedAdmin` and `syncNotificationEvents`, which lives in `src/`).                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 2   | Every migration statement that writes rows appears exactly once, and the appendix has as many rows as the script finds. **The count is 101, not the breakdown's 99**: 47 `INSERT`, 45 `UPDATE`, 5 `DELETE`, and 2 `DO` blocks and 2 `WITH` statements whose bodies write. `DELETE` counts, because a row a migration deleted is exactly what a sync must not recreate. One `DO` block only raises an error whose text says "delete", so string literals are blanked before a body is read. The splitter's cases are unit-tested. The breakdown's AC2 and T71.5 now say 101, and the issue was re-synced. |
| 3   | Every row with the `reference` layer names `key:`, `converge:` and `default:`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 4   | The "Not decided here" section names OD11 and IDEA-P1.2; a test holds both.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

**The edge cases the breakdown left open (ST3), settled in D-003:**

- **`settings.ts`:** every row is reference data, owned by the module that reads the key. The site
  name, the default locale and the instance secrets come from bootstrap. The brand values go to
  `corporate-site`.
- **The placeholder assets:** kernel reference data, synced before the settings that name them.
- **The onboarding tour:** kernel reference data. Content types are the kernel's model, and the
  kernel's `/me/onboarding` reads it.
- **The order workflow:** reference data in `default` mode.
- **The starter dashboard:** bootstrap.
- **Three files split in two:**
  - `catalog.ts`: the product type's minimum is reference data, and the demo fields go to `shop`;
  - `tax.ts`: the `standard` class is reference data, and the zone and the rate go to `shop`;
  - `shipping.ts`: the `manual` carrier is reference data, and the rest goes to `shop`.
- **The form field pool:** it travels with the contact form in `corporate-site`, because a form
  builder works with an empty pool.

**Found:**

- **Two reference rows exist only because a migration inserted them:** the `opening_balance` stock
  reason and the root costing policy. T71.4 carries them into definitions.
- **The install order the layers imply:** the root organisation, then the reference sync, then the
  owner, then recipes.
- **The NUL byte in the seed:** fixed in `8eb7ebe1`, above.

**Sabotage** (on committed code, restored with `git checkout --`, `sha256sum -c` OK):

- A new function exported from `prisma/seed/tax.ts`: AC1 went red naming it, and
  `data:inventory` printed "not in the appendix".
- A backfill row removed from the appendix: AC2 went red naming the statement.
- `converge:` removed from the currency row: AC3 went red naming the step.
- 🔴 The first attempt at the last two edited nothing: prettier pads table cells, so an exact
  pattern missed the rows, and the run was green for the wrong reason. I re-ran them with
  whitespace-tolerant patterns and checked the diff before running.

**DoD, "Owner approves D-003":** D71.1 to D71.5 were approved with the breakdown. The appendix and
the edge-case rulings are for the owner to read in this merge request.

## T71.2 — The reference-data registry, `syncReferenceData`, and its ledger (#1173)

One mechanism that every install and every upgrade runs, which modules contribute to, and which
obeys D71.2.

**What was built**

- **`src/data/reference/define.ts`: `defineReferenceData`.**
  - A definition declares a key (`<domain>.<name>`), an owner, `dependsOn`, `since`, the
    `converge` and `default` field lists, `rows(context, tx)`, and a **store**. The store's `read`,
    `create` and `update` let a row span tables or carry a composite key.
  - Every field a row carries is in exactly one list; `checkedRows` refuses a row that breaks this
    before anything is written.
- **`registry.ts`: `buildReferenceRegistry`.** It collects the kernel's and the modules'
  `contributes.referenceData` and validates them as one set. `buildModuleRegistry` calls it, so a
  broken definition fails when the manifests load, never halfway through an upgrade. It refuses:
  - an owner that is not the contributing unit;
  - a key contributed twice;
  - an unknown dependency;
  - a dependency on a module the owner does not depend on;
  - a cycle, named with its path.
- **`sync.ts`: `syncReferenceData(client, { modules, only, context, version })`.**
  - Definitions run in dependency order, **one transaction per definition**.
  - Per row: `created`, `converged`, `defaultUpdated`, `customised`, `deletedByOperator` or
    `unchanged`.
  - A failed definition is rolled back alone, its dependents are skipped, and the report is not
    `ok`.
- **`ledger.ts` and the `ReferenceDataLedger` model** (`reference_data_ledger`, migration
  `20260928100000_reference_data_ledger`).
  - One entry per (definition, row key): the owner, a sha256 of the `default` fields as the sync
    last wrote them, the release, and the time.
  - The hash is taken over a canonical serialisation: sorted keys, `Decimal` as its string, dates
    as ISO 8601. That is the breakdown's named risk, and it is unit-tested.
- **`npm run data:sync`** (`scripts/data-lifecycle/sync.ts`) applies the reference data of the
  modules `QUARKINO_MODULES` selects, prints the report, and exits 1 on any failure or skip.

**A decision the breakdown did not make: a row that was there before the ledger.** An instance
upgrading into M71 has rows the old seed wrote, and no ledger. If such a row's defaults already
equal the code's, the sync adopts it: it records the hash, and the row is tracked from then on.
If they differ, nobody can tell an operator's edit from an older default. So the sync records the
row with **no hash**, reports it `customised`, and never overwrites it. It errs toward the
operator, as D71.2 does.

**Acceptance criteria**

- `test/integration/reference-data-sync.test.ts`: 11 tests, against two fixture definitions
  (`test/fixtures/reference-data/module.ts`) over `settings` and `units_of_measure`, contributed by
  a module that exists only in tests.
- `test/unit/reference-data-registry.test.ts`: 14 tests.

| AC  | Evidence                                                                                                                                                                                      |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | On an empty database every row is created, `created` equals the row count per definition, and the ledger holds exactly the rows written.                                                      |
| 2   | A second run reports every row `unchanged`. A client with Prisma's query events on saw the reads and **no `UPDATE`, `INSERT` or `DELETE`**, ledger included.                                  |
| 3   | The operator edits `value` and a release changes `label` (converge): the label is written, the value kept, and the row is reported both `converged` and `customised`.                         |
| 4   | An operator's `name` survives a newer default, reported `customised`.                                                                                                                         |
| 5   | An untouched `name` and `decimals` move to the newer default; the ledger hash changes, and the next run is `unchanged`.                                                                       |
| 6   | A deleted row stays deleted (`deletedByOperator`). A key new in a release is created once, and not again.                                                                                     |
| 7   | Contributed in the wrong order, the definitions run in dependency order. A cycle throws `test.a → test.b → test.a`.                                                                           |
| 8   | A definition whose second row throws: its first row and its ledger entries are rolled back, the definition before it stands, the one depending on it is skipped, and `runSync` returns **1**. |
| 9   | Without the fixture module its definitions do not run. Enabled later, the next sync creates its rows.                                                                                         |
| 10  | 🔒 A default holding a secret-like value: the ledger's rows do not contain it, and every hash is 64 hex characters.                                                                           |

**Sabotage** (on committed code, diff checked before each run, restored with `git checkout --`,
`sha256sum -c` OK):

- The DoD's: `converge` ignores `label`. AC3 went red, and only AC3.
- The sync forgets that a ledger entry without a row means "deleted". AC6 went red: the deleted
  row came back.

**The new-model checklist, walked:**

- `personal-data.ts`: `holds: "none"`, with the reason.
- `scoped-tables.ts`: `global_`, the install's record; a per-organisation row keeps its
  organisation in its row key.
- `retention/policy.ts`: `retained`. Purging an entry would turn a deleted row into one the next
  upgrade recreates.
- Nothing else applies: no personal data, no organisation column, no decimal.
- The meta, unit, leakage-matrix, export-bundle and retention suites are green: 301 files, 3 125
  tests.

**The migration, proved rather than re-read.**

- It was generated with `prisma migrate diff --from-schema <HEAD's schema> --to-schema
prisma/schema.prisma`, which needs no database and cannot pick up anything else.
- The test template database, migrated by the suite, was then diffed against the new schema. The
  ledger does not appear.
- **Found:** four differences that predate this branch. An index Prisma does not know, a generated
  column, and two index names. `prisma migrate dev` would write them into a new migration as
  drops. They are recorded in M73's breakdown, whose `db:check` must make that diff empty.

## The default SMTP channel could not send (found in T71.3)

`seedDefaultNotificationChannel` builds the default email channel from `SMTP_*`. It wrote the
password under `pass`. M41 had renamed that key to `password`, and `password` is the only key the
SMTP provider reads. So:

- every install seeded after M41 with SMTP settings had a default channel that failed every send
  with `smtp_config_incomplete`;
- a migrated instance that ran the seed again had its repaired channel overwritten the same way.

No test sent through the channel the seed makes.

- **Fix:** the seed writes `password`.
- **Repair:** `20260928110000_smtp_channel_password_key` renames the key again for the rows
  written since. A channel holding both keys keeps `password` and drops the stale `pass`.
- **Test:** `test/integration/smtp-default-channel.test.ts` sends through the seeded channel with
  the provider's own parser, nodemailer standing in for the network. It also runs the repair over
  a channel with `pass` and one with both keys.
- **D-003:** its appendix classifies the two new statements as backfill (103 statements now).

**Sabotage** (committed first, restored with `git checkout --`, `sha256sum -c` OK): the seed back
to `pass`. The first test went red, because the provider refused the config.

## T71.3 — The kernel's reference data, ported (#1174)

Every kernel-owned seed step is now a definition in the domain that owns it, contributed by the
kernel's manifest: 18 definitions, each with its D71.2 split from D-003's table.

**Where each one lives**

| Domain           | Definitions                                                                                             | Converge                                                      | Default                                                        |
| ---------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | -------------------------------------------------------------- |
| `authz`          | `authz.system-roles`                                                                                    | level, sort order, `isSystem`, the grants                     | name, description                                              |
| `settings`       | `settings.defaults`                                                                                     | group, type, label, options, `isPublic`, sort order           | value                                                          |
| `security`       | `security.settings`                                                                                     | the same                                                      | value (the code's defaults)                                    |
| `notifications`  | `notifications.events`, `.routes`, `.templates`, `.translations`, `.settings`, `.default-channel`       | an event's label, description and audiences; a channel's kind | whether an event or route sends; wording; the channel's config |
| `reference`      | `reference.countries`, `reference.divisions`                                                            | a country's ISO data; a division's level and codes            | a division's parent and name                                   |
| `media`          | `media.placeholder-assets`, `.upload-policies`, `.upload-policy-translations`, `.attachment-field-sets` | an asset's kind and storage key; `isSystem`                   | every limit; wording; the members                              |
| `content/layout` | `layout.presets`                                                                                        | `isSeeded`                                                    | name, description, shapes                                      |
| `onboarding`     | `onboarding.tour-fields`, `onboarding.tour-type`                                                        | a field's type; the type's kind and `isRoutable`              | labels, the name, the field list                               |

- **The data has one copy.** The setting specs (`src/services/settings/setting-specs.ts`), the
  security specs, the Persian templates, the presets, the placeholder assets, the tour fields and
  the vendored geography (`src/services/reference/data/geo.json`) moved into `src/`. The old seed
  functions import them. They stay whole rather than becoming wrappers until T71.12, because AC1
  compares two implementations.
- **Brand values leave the kernel.** The specs carry neutral values: the site name and the default
  locale come from the install's context, and the title, tagline, logos, contact details, social
  links and legal identity start empty. `prisma/seed/settings.ts` lays the demo's values over them,
  so the seed writes what it always wrote; they move to the `corporate-site` recipe in T71.9.
- **A setting the sync moves** to a newer default is written to the settings history, like any
  other change (M37 T37.1b).
- **The SMTP password is never compared or hashed.** The channel's config is compared through
  `secretDigest`, a new HMAC keyed by `ENCRYPTION_KEY` in `secret-box.ts`, so neither the
  comparison nor the ledger holds the password.
- **Changed on purpose, and recorded in D-003:**
  - The channel's config is a default. The seed rewrote it on every run; the sync follows the
    environment only while nobody has edited the channel in the panel.
  - The upload policies' Persian copy is a default; the seed rewrote it.
  - The tour type's kind and `isRoutable` converge; the seed never updated them.
- **Reminders are commerce's**, not the kernel's. All four fire on commerce state, so they move to
  T71.4, and D-003's row says so.
- **A moved division is refused, not half-done.** A newer dataset may rename an untouched division;
  moving one is a subtree's paths and an operator's act.

**Acceptance criteria** — `test/integration/reference-data-kernel.test.ts`, 10 tests;
`test/helpers/reference-parity.ts` is the comparison T71.5 and T71.10 reuse.

| AC  | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | The old functions, in `prisma/seed.ts`'s order, then the sync, from the same migrated database, compared by natural key, every column but generated ids and timestamps (foreign keys as the natural key they point at, the SMTP password decrypted). 14 tables, none empty, more than 1 000 divisions. **The only differences are the demo's brand copy** (below). The upgrade half: the old seed, then the sync, changes **nothing**, creates nothing, and reports exactly the brand keys `customised`. A second sync touches no definition. |
| 2   | An operator renames a system role, clears `isSystem`, lowers its level, drops a grant and adds a foreign one. The sync keeps the name and restores the rest. `test/unit/system-roles.test.ts` passes unchanged.                                                                                                                                                                                                                                                                                                                               |
| 3   | 🔒 The channel is made from `SMTP_*` and `EMAIL_FROM`; the password is a secret-box envelope that decrypts to the environment's value, no `pass` key, and the ledger does not contain it. No `SMTP_HOST`, no channel. A rotated `SMTP_PASS` reaches an untouched channel; an operator's edited host survives.                                                                                                                                                                                                                                 |
| 4   | 🔔 An event's label is restored; an operator's `isEnabled: false` is kept, and so is an edited Persian subject.                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 5   | A renamed preset keeps its name; a deleted one and a soft-deleted one are not recreated.                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

The parity output, as the test asserts it (seed on the left, sync on the right):

```
settings/contact_email.value      settings/instagram_url.value       settings/og_image.value
settings/contact_phone.value      settings/legal_country_code.value  settings/pinterest_url.value
settings/copyright_text.value     settings/legal_name.value          settings/tagline.value
settings/favicon.value            settings/logo.value                settings/tiktok_url.value
settings/governing_law.value
```

**Sabotage** (on committed code, diff checked before each run, restored with `git checkout --`,
`sha256sum -c` OK):

- Countries lose their continent. Both halves of AC1 went red: the fresh comparison, and the
  upgrade, where the sync converged the old seed's regions away.
- The preset read skips soft-deleted rows. AC5 went red, and only AC5: the soft-deleted preset was
  recreated.
- The channel stores the SMTP password as it came. Both AC3 tests went red, and so did AC1 and the
  second sync, which compare the password decrypted.

**The guards this moved, each fixed at the cause:**

- `tree-rules-shared` caught the divisions store computing a child's path by hand. It was copied
  from the seed, which the guard never read. It calls `childPathDepth` now.
- `organization-scope-reads` caught the placeholder read without an organisation. It narrows to
  the root organisation now, so a tenant's upload with the same checksum is never taken for a
  placeholder. `organization-create-sites` gets its first `DELIBERATELY_ROOT` entry, with the
  reason: the install writes the placeholders before any tenant exists.
- `role-lookups`: the roles store selects `level` by name.
- `calendar-pinning`: the calendar setting takes its value and options from `REPORT_CALENDARS` and
  `DEFAULT_REPORT_CALENDAR`, not quoted names.
- `setting-overrides`, `public-settings-allowlist` and `sale-rules-instance-only` parsed the seed's
  source. They read the shipped rows now (`test/helpers/shipped-settings.ts`), and **see two
  security keys the regex never reached**: `sign_in_risk_admin` and `sign_in_risk_customer`. Both
  are instance-only through their group, so the pinned overridable set is unchanged.
- `attachment-metadata` asks the kernel's definition which field sets the install creates, instead
  of grepping a file.

**Also fixed in passing:** `smtp-default-channel.test.ts` (the previous commit) built an email
without `html`, which `tsconfig.test.json` refuses. Amended into that commit.

## T71.4 — Commerce's, content's and engagement's reference data (#1175)

Every module-owned seed step is now a definition its module contributes: commerce 18, content 1,
engagement 1. An instance without commerce gets none of commerce's rows, and one that enables it
later gets them on the next sync.

**Where each one lives**

| Definition                                                     | Converge                                    | Default                           | Why the split                                                                       |
| -------------------------------------------------------------- | ------------------------------------------- | --------------------------------- | ----------------------------------------------------------------------------------- |
| `commerce.base-currency`                                       | —                                           | every field                       | The install's currency (D71.5), derived from its code, never a literal              |
| `commerce.customer-groups`                                     | —                                           | every field, `isDefault` included | Making another group the default demotes this one; a converged flag would leave two |
| `tax.classes`                                                  | —                                           | every field                       | The panel edits a class's kind                                                      |
| `inventory.units`                                              | concept, ratio, base                        | name, decimals, order             | The ratio is arithmetic                                                             |
| `inventory.stock-reasons`                                      | kind, `isSystem`                            | name, switch, order               | As the seed                                                                         |
| `inventory.stock-locations`                                    | `isDefault`                                 | name                              | One per organisation, keyed `<organisation>:default`                                |
| `inventory.costing-policy`                                     | —                                           | method, note                      | Only a migration wrote it until now                                                 |
| `numbering.series`                                             | —                                           | every field but the counter       | The counter is the record of what was issued                                        |
| `order.states`, `order.transitions`                            | —                                           | every field                       | The workflow screen edits them (AC5)                                                |
| `claims.states`, `.transitions`, `.reasons`                    | the structure, the gates, the rules         | names and order                   | Nothing but the code writes the return process                                      |
| `shipping.carriers`                                            | provider                                    | name, switch, order               | The manual carrier                                                                  |
| `catalog.product-fields`, `catalog.product-type`               | a field's type; the type's kind and routing | labels, limits, the field list    | The five fields commerce reads by name                                              |
| `notifications.reminders`                                      | copy and wiring                             | switch, offsets, batch size       | Commerce's, since T71.3                                                             |
| `commerce.settings`, `content.settings`, `engagement.settings` | the row's shape                             | the value                         | By `settingOwner`                                                                   |

- **The base currency is derived, not listed.** `currencyDefaults(code)` takes the minor unit,
  name and symbol from CLDR through `Intl`. ECMA-402's `CurrencyDigits` is where
  `Intl.NumberFormat` gets fraction digits, and V8 answers it from ICU's CLDR `currencyData`,
  which overrides ISO 4217 where practice differs. The rial is 2 in ISO and 0 in CLDR, and 0 is
  what the payment provider that settles it already holds it at. The toman, which ISO does not
  issue, is declared. An unknown code is refused rather than given a guessed minor unit.
  `test/unit/currency-defaults.test.ts` pins the values, so an ICU upgrade that changes one fails
  there first.
- **A currency's minor unit never changes in a sync.** Amounts are stored in minor units, so a
  changed one reprices everything already stored. The store refuses it loudly: that is a data
  migration.
- **The product type's minimum** is five fields: price, compare-at price, availability, featured
  and featured image. Each is read by name in the code. They keep the positions the full catalogue
  gives them (2, 3, 4, 6, 24), so a shop that applies the `shop` recipe (T71.9) gets back the form
  it had. The price labels name the base currency, and a currency without cents reads
  `Price (IRR)`. `PRODUCT_TYPE_KEY` moved to its own module, so the definition does not pull the
  read service's graph into the seed.
- **The shipped workflow graphs are checked before anything is written** (AC5).
  `src/services/workflow/default-graph.ts` checks every transition's states, its gate against
  `CAPABILITIES`, and every guard and effect key against its registry, in the right slot. A wrong
  graph fails the definition, naming each problem.
- **Changed on purpose, and recorded in D-003:**
  - the seed rewrote the order workflow and a numbering series' prefix on every run, undoing an
    operator's edits; both are defaults now;
  - the three SEO settings the demo wrote are neutral in the specs; the SEO title is built from
    the site name, and the demo's description moves to the `corporate-site` recipe.
- **Data moved into `src/`**, and the old seed functions import it:
  - `order/workflow/default-workflow.ts`
  - `order/claim/default-process.ts`
  - the series, units and reminders beside their definitions
  - the five product fields

**The engine gained `afterCommit`.** A store may name what has to happen outside the database once
its rows are committed. The sync calls it with the keys created and updated. A failure is reported
and the rows stand.

The roles store uses it for a defect this found. When a sync removed a grant from a system role,
every holder kept the grant in the capability cache until the entry expired: the stale positive
`role-writes.test.ts` exists for. The old seed had the same defect, invisible because that guard
does not read `prisma/`. The bust runs after the commit, because a request that read between a
bust and the commit would cache the old grants again. Grant changes are also written to the
history, as the admin's grant path writes them.

**Acceptance criteria** — `test/integration/reference-data-modules.test.ts`, 15 tests;
`test/unit/currency-defaults.test.ts`, 5.

| AC  | Evidence                                                                                                                                                                                                                                                                                                                                                 |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | The old functions against the sync, with EUR as the base currency, 20 tables by natural key. The only differences: the costing policy, which only a migration wrote until now, and the demo's SEO description. The upgrade half: the old seed, then the sync, creates only the costing policy and changes no value. A second sync touches no definition. |
| 2   | With `IRR`, the only currency is IRR, minor unit 0, and the price field reads `Price (IRR)`. An unknown code fails the definition and writes nothing. An existing currency's changed minor unit is kept.                                                                                                                                                 |
| 3   | With `QUARKINO_MODULES=content`, no commerce reference table gains a row.                                                                                                                                                                                                                                                                                |
| 4   | Content first, then commerce enabled: every commerce table has its rows. The shop adds a shipping method and a product, and `POST /checkout` returns 201 with an order in `pending_payment`, in EUR.                                                                                                                                                     |
| 5   | An operator's renamed state, edited transition and deleted transition all survive a sync. A shipped transition naming an unknown effect, or gated by a permission string, fails the definition and writes nothing.                                                                                                                                       |
| DoD | Numbering: a deleted series is not recreated, and an operator's prefix and the counter survive. Claims: a gate set to `claims.process` (#1028's shape) converges back; a reason's renamed name stays and its rule converges. Stock locations: an organisation created later gets its default on the next sync.                                           |

**Sabotage** (on committed code, diff checked before each run, restored with `git checkout --`,
`sha256sum -c` OK):

- The roles store stops busting after the commit. The cache test went red, and only it, which
  also shows the capability cache is live in the suite and the test measures it.
- The graph check stops asking the effect registry. The unknown-effect test went red, and only it.
- The currency store stops refusing a minor-unit change. The CLDR test went red, and only it. The
  test that looked like it covered this before the split did not: an edited row is kept as
  customised whether or not the store refuses.

**Found, and fixed here:**

- **The parity tests could be green for the wrong reason, T71.3's included.** `resetDatabase`
  restores units, stock reasons, numbering, the default location and the system upload policies.
  So both sides of a comparison started from the same rows: the seed's upsert left them alone,
  and the sync adopted them. `withoutRestoredRows` removes them first, so each side writes its own.
  Every definition still matched.
- **Three file-walking guards could not see T71.3's new files.** `role-writes`, `history-writes`
  and `reorder-sites` read `git ls-files`, and the files were untracked when the meta suite ran
  before that commit. T71.3's commit on its own fails them; this commit closes all three, in the
  code where the finding was real (the cache bust, the history) and with a written reason where it
  was not (a preset's rows are numbered from its own shape). From here on, the suite runs after
  `git add -N`.
- **D-003 said only a migration writes `opening_balance`.** `STOCK_REASONS` has held it since
  T38.3a, so the seed wrote it too. Both rows are corrected.
- **`organization-scope-reads` keyed exemptions by basename only**, and every domain now has a
  `reference-data.ts`. It takes a path key now, and a shared basename fails only when an entry
  uses the bare name. The costing-policy read narrows through `whereForOrg`. The stock-location
  read is declared: it gives every organisation its default.
- **The disk that holds Docker's data was full**, and the test database could not checkpoint. With
  the owner's approval, unused images were pruned (9.9 GB). No volume or container was touched.

## #1284 — The import file policy refused JSONL on every real install (found in T71.5)

T71.5 builds a database from the whole migration chain, deletes every reference row a migration
inserted, syncs them back from the code and compares. It found two rows the code had moved and no
migration had followed.

- **`import_file` refused `.jsonl`.** M57 T57.6 added JSONL import, and with it `jsonl` and three
  MIME types to the policy declared in `policy-defaults.ts`.
  - The row `20260902110000_import_file_policy` inserted kept `csv` and `xlsx`.
  - The seed upserts a policy with an empty `update`, and the migration runs first, so that row
    stood on every instance, fresh installs included.
  - The import gate enforces the row. So a JSONL import was refused with `upload.type_not_allowed`
    everywhere but in the test suite, where `resetDatabase` rewrites every system policy from the
    declaration before each test.
- **The `fulfillment` role's description** gained "the order desk" in M39's code; the migrated row
  did not. Cosmetic, but a fresh install and a migrated one disagreed.

**Fix:** `20260928120000_reference_row_repairs` moves each row to the declaration **only while it
still holds exactly what the earlier migration shipped**. A policy an operator tightened, and a
description an operator rewrote, are kept: the D71.2 rule for an untouched default. D-003 now
counts 105 statements in 61 migrations.

**Test:** `test/integration/reference-row-repairs.test.ts` runs the repair over the shipped rows,
over a tightened policy and over a rewritten description.

**Sabotage** (committed first, restored with `git checkout --`, `sha256sum -c` OK): the policy's
`WHERE` made to match nothing. The JSONL test went red, and only it.

## T71.5 — The rows migrations insert, reproduced by the sync (#1176)

The M73 squash may drop every `INSERT` from the baseline only if something else writes the same
rows on a fresh database. This proves it while the old chain still exists to compare against.

`test/integration/migration-reference-parity.test.ts`:

1. builds its own database from the whole chain with `prisma migrate deploy`, which takes about
   two seconds;
2. snapshots every table a `reference` statement wrote;
3. deletes those rows in foreign-key order;
4. runs `syncReferenceData` for every unit;
5. compares by natural key and value.

The statements come from D-003's appendix B, which `npm run data:inventory` holds to the
migrations. A `reference` statement into a table the test cannot snapshot fails it, rather than
being skipped.

| AC  | Evidence                                                                                                                                                                                                                                                                                                                                                    |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 24 reference statements over seven tables: roles, their grants, upload policies, units, the default location, stock reasons and the starting costing policy. Every row comes back with the same values. The sync writes more only where the seed did too (the units beyond `piece`, the reasons beyond `opening_balance`), and the test names those tables. |
| 2   | 79 backfills, one test case each, named by statement and carrying D-003's reason. Reported, never skipped silently. The list is below.                                                                                                                                                                                                                      |
| 3   | 🔒 The migrations granted each system role exactly what `SYSTEM_ROLES` grants, and so does the sync. They did not disagree, so there was no defect to fix here.                                                                                                                                                                                             |
| 4   | This commit touches no migration: `git diff --stat HEAD~1 -- prisma/migrations` is empty. The two drifts the test found were fixed in the commit before it (#1284), as a new migration.                                                                                                                                                                     |

The two bootstrap statements, the root organisation and its key claim, are named in the test and
left to T71.6.

**Sabotage** (on committed code, restored with `git checkout --`, `sha256sum -c` OK): the stock
reasons' definition drops `opening_balance`. AC1 went red, and only AC1: the row the migration
inserted did not come back.

**Found:** the two drifts #1284 fixed, above. The test found them on its first run; they are why
it exists.

<details>
<summary>The 79 backfills, and why a fresh database needs nothing from each (M73's licence to drop them)</summary>

| Statement                                                  | Writes                               | Why a fresh database needs nothing from it                                                                                                                                                                               |
| ---------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `20260810152937_add_admin_role#1`                          | UPDATE `users`                       | set an admin tier on existing admins; a fresh database has no users                                                                                                                                                      |
| `20260812100000_add_entry_search#1`                        | UPDATE `entries`                     | computed the search vector of existing entries; a new entry gets its own on write                                                                                                                                        |
| `20260812110000_add_term_search#1`                         | UPDATE `terms`                       | the same for existing terms                                                                                                                                                                                              |
| `20260818140000_add_entry_translation_group_and_url_key#1` | UPDATE `entries`                     | filled a new column on existing entries; the entry service writes it for new ones                                                                                                                                        |
| `20260818140000_add_entry_translation_group_and_url_key#2` | UPDATE `entries`                     | filled a new column on existing entries; the entry service writes it for new ones                                                                                                                                        |
| `20260820100000_add_cart_coupons#1`                        | INSERT `cart_coupons`                | copied existing carts' coupon into the join table                                                                                                                                                                        |
| `20260820150000_add_order_workflow#1`                      | UPDATE `orders`                      | gave existing orders a workflow state key                                                                                                                                                                                |
| `20260821100000_add_product_kind_and_order_grants#1`       | UPDATE `download_grants`             | counted existing download grants' uses                                                                                                                                                                                   |
| `20260822100000_shipping_rule_engine#1`                    | UPDATE `shipping_zones`              | rewrote existing shipping zones and methods into the rule engine's columns                                                                                                                                               |
| `20260822100000_shipping_rule_engine#2`                    | UPDATE `shipping_methods`            | rewrote existing shipping zones and methods into the rule engine's columns                                                                                                                                               |
| `20260822100000_shipping_rule_engine#3`                    | UPDATE `shipping_methods`            | rewrote existing shipping zones and methods into the rule engine's columns                                                                                                                                               |
| `20260822100000_shipping_rule_engine#4`                    | UPDATE `shipping_methods`            | rewrote existing shipping zones and methods into the rule engine's columns                                                                                                                                               |
| `20260822120000_entry_field_claims#1`                      | INSERT `entry_field_claims`          | derived claims from existing entries; recipes write entries through the entry service, which takes the claim (D71.3)                                                                                                     |
| `20260822140000_roles_as_data#3`                           | INSERT `role_assignments`            | assigned existing admins a role from the retired `admin_role` column; a fresh install has no users, and bootstrap assigns the owner's (T71.6)                                                                            |
| `20260823100000_two_factor_policy_role_keys#1`             | DO `settings`                        | rewrote an existing `two_factor_policy` value to role keys; the reference default is already in that form                                                                                                                |
| `20260823110000_drop_admin_role#1`                         | INSERT `role_assignments`            | assigned existing admins a role from the retired `admin_role` column; a fresh install has no users, and bootstrap assigns the owner's (T71.6)                                                                            |
| `20260824150000_organizations_and_memberships#2`           | INSERT `memberships`                 | enrolled existing users in the root organisation; bootstrap enrols the owner, sign-up everyone after                                                                                                                     |
| `20260824160000_enrol_new_users_in_root_organization#1`    | INSERT `memberships`                 | enrolled existing users in the root organisation; bootstrap enrols the owner, sign-up everyone after                                                                                                                     |
| `20260829000000_m36_upload_policies#2`                     | UPDATE `assets`                      | moved existing assets onto a policy, and retired two settings keys the reference settings no longer define                                                                                                               |
| `20260829000000_m36_upload_policies#3`                     | UPDATE `assets`                      | moved existing assets onto a policy, and retired two settings keys the reference settings no longer define                                                                                                               |
| `20260829000000_m36_upload_policies#4`                     | DELETE `settings`                    | moved existing assets onto a policy, and retired two settings keys the reference settings no longer define                                                                                                               |
| `20260829040000_m36_attachment_backfill#1`                 | WITH `attachments`                   | turned existing media fields into attachments                                                                                                                                                                            |
| `20260829040000_m36_attachment_backfill#2`                 | INSERT `attachments`                 | turned existing media fields into attachments                                                                                                                                                                            |
| `20260829040000_m36_attachment_backfill#3`                 | INSERT `attachments`                 | turned existing media fields into attachments                                                                                                                                                                            |
| `20260829040000_m36_attachment_backfill#4`                 | INSERT `attachments`                 | turned existing media fields into attachments                                                                                                                                                                            |
| `20260829040000_m36_attachment_backfill#5`                 | INSERT `attachments`                 | turned existing media fields into attachments                                                                                                                                                                            |
| `20260829150000_m46_entry_rows_and_columns#1`              | INSERT `entry_rows`                  | wrapped existing entry blocks in a row and a column                                                                                                                                                                      |
| `20260829150000_m46_entry_rows_and_columns#2`              | INSERT `entry_columns`               | wrapped existing entry blocks in a row and a column                                                                                                                                                                      |
| `20260829150000_m46_entry_rows_and_columns#3`              | UPDATE `entry_blocks`                | wrapped existing entry blocks in a row and a column                                                                                                                                                                      |
| `20260830110000_product_units#2`                           | INSERT `product_units`               | gave every existing product its implicit unit                                                                                                                                                                            |
| `20260830130000_units_in_the_purchase_path#1`              | UPDATE `reservations`                | pointed existing reservations, cart and order lines at a unit                                                                                                                                                            |
| `20260830130000_units_in_the_purchase_path#2`              | UPDATE `cart_lines`                  | pointed existing reservations, cart and order lines at a unit                                                                                                                                                            |
| `20260830130000_units_in_the_purchase_path#3`              | UPDATE `order_lines`                 | pointed existing reservations, cart and order lines at a unit                                                                                                                                                            |
| `20260830160000_opening_balances#2`                        | INSERT `stock_movements`             | recorded existing stock as an opening balance                                                                                                                                                                            |
| `20260830160000_opening_balances#3`                        | UPDATE `product_units`               | recorded existing stock as an opening balance                                                                                                                                                                            |
| `20260830170000_stock_binds_to_translation_group#1`        | UPDATE `product_units`               | merged existing product units per translation group                                                                                                                                                                      |
| `20260830170000_stock_binds_to_translation_group#2`        | DELETE `product_units`               | merged existing product units per translation group                                                                                                                                                                      |
| `20260830170000_stock_binds_to_translation_group#3`        | UPDATE `reservations`                | merged existing product units per translation group                                                                                                                                                                      |
| `20260830170000_stock_binds_to_translation_group#4`        | UPDATE `cart_lines`                  | merged existing product units per translation group                                                                                                                                                                      |
| `20260830170000_stock_binds_to_translation_group#5`        | UPDATE `order_lines`                 | merged existing product units per translation group                                                                                                                                                                      |
| `20260830170000_stock_binds_to_translation_group#6`        | UPDATE `entry_prices`                | merged existing product units per translation group                                                                                                                                                                      |
| `20260830170000_stock_binds_to_translation_group#7`        | UPDATE `stock_movements`             | merged existing product units per translation group                                                                                                                                                                      |
| `20260830170000_stock_binds_to_translation_group#8`        | DELETE `product_units`               | merged existing product units per translation group                                                                                                                                                                      |
| `20260830170000_stock_binds_to_translation_group#9`        | INSERT `stock_movements`             | merged existing product units per translation group                                                                                                                                                                      |
| `20260830170000_stock_binds_to_translation_group#10`       | UPDATE `product_units`               | merged existing product units per translation group                                                                                                                                                                      |
| `20260830180000_inventory_items#1`                         | INSERT `inventory_items`             | gave existing serialised stock an item row                                                                                                                                                                               |
| `20260831018000_hold_lifetime#1`                           | UPDATE `reservations`                | dated existing reservations                                                                                                                                                                                              |
| `20260831019000_payments_links_and_partial#1`              | UPDATE `orders`                      | marked existing paid orders fully paid                                                                                                                                                                                   |
| `20260831153000_invoice_numbers_into_series#1`             | DO `numbering_series`                | carried an existing instance's last invoice number into its series; a fresh series starts at its first number                                                                                                            |
| `20260831600000_m41_notification_channels_and_reminders#1` | UPDATE `notification_event_channels` | rewrote existing channels, templates and deliveries onto channel kinds                                                                                                                                                   |
| `20260831600000_m41_notification_channels_and_reminders#2` | UPDATE `notification_templates`      | rewrote existing channels, templates and deliveries onto channel kinds                                                                                                                                                   |
| `20260831600000_m41_notification_channels_and_reminders#3` | UPDATE `notification_deliveries`     | rewrote existing channels, templates and deliveries onto channel kinds                                                                                                                                                   |
| `20260831600000_m41_notification_channels_and_reminders#4` | UPDATE `notification_channels`       | rewrote existing channels, templates and deliveries onto channel kinds                                                                                                                                                   |
| `20260901440300_m44_user_relations#1`                      | INSERT `user_relations`              | moved existing favourites into user relations                                                                                                                                                                            |
| `20260901440500_m44_entry_hierarchy#1`                     | UPDATE `entries`                     | gave existing entries a path                                                                                                                                                                                             |
| `20260903202000_m55_coupon_rulebooks#1`                    | INSERT `coupon_rulebooks`            | gave every existing coupon a rulebook                                                                                                                                                                                    |
| `20260903202000_m55_coupon_rulebooks#2`                    | INSERT `coupon_rulebook_versions`    | gave every existing coupon a rulebook                                                                                                                                                                                    |
| `20260903202000_m55_coupon_rulebooks#3`                    | UPDATE `coupon_rulebooks`            | gave every existing coupon a rulebook                                                                                                                                                                                    |
| `20260903202000_m55_coupon_rulebooks#4`                    | UPDATE `coupons`                     | gave every existing coupon a rulebook                                                                                                                                                                                    |
| `20260905100000_m62a_instance_calendar#1`                  | UPDATE `settings`                    | renamed an existing `reports_calendar` setting; the reference setting is `instance_calendar`                                                                                                                             |
| `20260905100000_m62a_instance_calendar#2`                  | DELETE `settings`                    | renamed an existing `reports_calendar` setting; the reference setting is `instance_calendar`                                                                                                                             |
| `20260906130000_m54_retire_provinces#1`                    | INSERT `divisions`                   | moved existing countries and provinces into the division tree; on a fresh database the countries table is still empty here, and the divisions reference data writes the tree                                             |
| `20260906130000_m54_retire_provinces#2`                    | INSERT `divisions`                   | moved existing countries and provinces into the division tree; on a fresh database the countries table is still empty here, and the divisions reference data writes the tree                                             |
| `20260908240000_fragile_moves_to_shipping#1`               | UPDATE `entries`                     | moved an existing product flag into shipping data                                                                                                                                                                        |
| `20260915100000_coupon_redemption_ledger#1`                | INSERT `coupon_redemptions`          | recorded existing coupon uses in the ledger                                                                                                                                                                              |
| `20260915110000_redemption_effects_and_unpaid_expiry#1`    | UPDATE `order_transitions`           | amended an existing order workflow; a fresh database has no transitions yet, and the order-workflow reference data already carries these effects, the guard and the 2 880-minute timer (`prisma/seed/order-workflow.ts`) |
| `20260915110000_redemption_effects_and_unpaid_expiry#2`    | UPDATE `order_transitions`           | amended an existing order workflow; a fresh database has no transitions yet, and the order-workflow reference data already carries these effects, the guard and the 2 880-minute timer (`prisma/seed/order-workflow.ts`) |
| `20260915110000_redemption_effects_and_unpaid_expiry#3`    | UPDATE `order_transitions`           | amended an existing order workflow; a fresh database has no transitions yet, and the order-workflow reference data already carries these effects, the guard and the 2 880-minute timer (`prisma/seed/order-workflow.ts`) |
| `20260915110000_redemption_effects_and_unpaid_expiry#4`    | UPDATE `order_transitions`           | amended an existing order workflow; a fresh database has no transitions yet, and the order-workflow reference data already carries these effects, the guard and the 2 880-minute timer (`prisma/seed/order-workflow.ts`) |
| `20260919100000_spec_key_unique_per_form#1`                | UPDATE `spec_keys`                   | copied existing spec keys' form                                                                                                                                                                                          |
| `20260921120000_drop_unread_translations#1`                | DELETE `translations`                | deleted translations nothing reads                                                                                                                                                                                       |
| `20260921130000_refile_redirect_dismissals#1`              | UPDATE `audit_logs`                  | refiled existing audit rows                                                                                                                                                                                              |
| `20260921140000_short_link_organization#1`                 | UPDATE `short_links`                 | gave existing short links an organisation                                                                                                                                                                                |
| `20260921140000_short_link_organization#2`                 | UPDATE `short_links`                 | gave existing short links an organisation                                                                                                                                                                                |
| `20260922160000_total_price_keys#1`                        | UPDATE `content_field_definitions`   | marked existing price field definitions as integers; the catalogue writes new ones that way                                                                                                                              |
| `20260928110000_smtp_channel_password_key#1`               | UPDATE `notification_channels`       | repaired channels a re-seed wrote with the pre-M41 `pass` key; a fresh install's channel is written with `password`                                                                                                      |
| `20260928110000_smtp_channel_password_key#2`               | UPDATE `notification_channels`       | dropped the stale `pass` beside a working `password`; a fresh install never writes `pass`                                                                                                                                |
| `20260928120000_reference_row_repairs#1`                   | UPDATE `upload_policies`             | moved `import_file` to the declaration's `jsonl` and MIME types where it still held what the earlier migration shipped (#1284); a fresh install's sync writes the declaration                                            |
| `20260928120000_reference_row_repairs#2`                   | UPDATE `roles`                       | gave `fulfillment` the description its code has where it still held the old one (#1284); a fresh install's sync writes the code's                                                                                        |

</details>

## T71.6 — Bootstrap: the instance's first identity, once (#1177)

`bootstrapInstance(prisma, inputs)` in `src/data/bootstrap/`, and `npm run data:bootstrap` over it
until M74's CLI. In D-003's install order: every input is checked before anything is written, then
the root organisation, then `syncReferenceData` told the site's inputs, then ONE transaction for
the owner, the install tier, the owner's starter dashboard and, last, the `instance_bootstrap`
record. The record is checked first of all, so a second run is a reported no-op, and one whose
variables were removed as it asked still exits 0.

| AC  | Evidence (`test/integration/bootstrap.test.ts`)                                                                                                                                                                                                                                                                                                       |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | From a database with no root organisation (as the squashed baseline will give): the root and its key claim, the owner as `ADMIN` with `super_admin` and `developer`, e-mail verified, enrolled in the root by the trigger, the six-widget starter board, and the record. The generated password verifies against the argon2id hash; another does not. |
| 2   | 🔴 The regression test for the seed's reset: a second call with another password, name and currency returns `alreadyBootstrapped` with the first date, and the hash, every identity row, the history and the currencies are unchanged.                                                                                                                |
| 3   | `ADMIN_EMAIL`/`ADMIN_PASSWORD` set the owner once; the result says to remove them, the password first. A second run with a new `ADMIN_PASSWORD` says it was not read and changes nothing; a run with the variables removed still succeeds.                                                                                                            |
| 4   | The owner's own address as `developer.email`, in another case and padded, is refused and writes nothing. A named developer gets `developer`, the owner `super_admin` only, each with their own generated password.                                                                                                                                    |
| 5   | A malformed address, an unknown locale and an unknown currency are reported together, each with its variable; not one identity row, and not one ledger row (the ledger is emptied first, so a sync that started would show). A password the policy refuses, and the example's placeholder, are refused. The command exits 1.                          |
| 6   | 🔒 The generated password appears once in the command's output; no `logger` call carries it, and a scan of **every table, every column, as text** finds it nowhere. Its hash is in no history row. A strict policy (64 characters, every class) is met fifty times out of fifty.                                                                      |
| 7   | 🔒 No `owner.email` (absent, blank, or no `ADMIN_EMAIL`) is refused: there is no default account (CWE-1392).                                                                                                                                                                                                                                          |

Beyond the ACs: an existing account is given its roles and nothing else (its password stays, the
unused password is reported, the `role` change is in the history), a deleted one is refused, a
lapsed `super_admin` is made permanent, and an answer cached before bootstrap is busted after it.
An upgrade (a sync told nothing) keeps the install's name, locale and currency. Two bootstraps at
once make one owner and one record.

**Decisions.**

- **The install tier always exists.** Without `developer.email` the owner holds `developer` as
  well: `instance:manage` and `locales:manage` would otherwise belong to nobody, and no role below
  the tier can grant it. D71.5 says the developer is the owner "when it differs"; this reads it
  literally.
- **The site's inputs are the sync's context**, not settings written beside it, and every later
  sync not told a context reads them from the record (`installedContext`). Without it the first
  upgrade would move `site_title` back to "Quarkino".
- **`instance_bootstrap`** (new model): one row, held to one by a CHECK constraint; the owner
  (`SET NULL` on erasure), the three inputs, the release, the date. Never a secret.
- **The environment.** The seed's `ADMIN_*` and `DEVELOPER_*` names are kept; the site's are
  `QUARKINO_SITE_NAME`, `QUARKINO_DEFAULT_LOCALE`, `QUARKINO_BASE_CURRENCY`. `.env.example` no longer
  ships an uncommented placeholder password, and bootstrap refuses that value.

**Found, and fixed here.**

- **A second default currency.** Reference data synced before bootstrap chose `IRR` left `EUR` the
  default; the sync then created `IRR` as a second one. The currency store now lets a new base
  currency take over only from a default the sync wrote and nobody touched, which the ledger
  knows; an operator's default stands and the new currency is created beside it. Both are tested.
- **`currencyDefaults` moved to `src/lib/money/`.** Bootstrap validates the base currency before any
  module's data is written, and M76 forbids the kernel importing a module.
- **The legacy seed's reset.** `seedAdmin` no longer writes `passwordHash` on update, so
  `npm run prisma:seed` stops resetting the owner's password before T71.12 removes it.

**For T71.10** (written into its section): `installInstance` is the schema check, then
`bootstrapInstance`, then the recipes. And `upgradeInstance` must **adopt** an instance installed
before the record existed, recording the context it actually has; until then its syncs use D71.5's
defaults.

**Registries.** `InstanceBootstrap` in `personal-data.ts` (personal, by `ownerId`, no export,
detach), `scoped-tables.ts` (global) and `retention/policy.ts` (retained). Bootstrap is declared in
`role-writes` (a writer; its grants bust after the commit), `history-writes` (capturing),
`claim-sites` (the account's `role` raise, under the bootstrap lock) and `grant-expiry-reads` (it
reads a grant whatever its expiry, to make it permanent). `role-lookups` gained **`NO_ACTOR`**: a
role write with no actor to outrank, whose exemption holds only while nothing outside `src/data/`
imports the file, directly or transitively; the test walks the import graph. The T71.5 chain test
now proves `ensureRootOrganization` gives back exactly the root organisation and key claim the
migrations inserted.

**Sabotage** (on committed code, restored with `git checkout --`, `sha256sum -c` OK each time):

| Broken                                            | Red                                                                  |
| ------------------------------------------------- | -------------------------------------------------------------------- |
| the record is not checked before the inputs       | AC2, AC3 and "the record is checked before any input"                |
| the sync ignores the recorded context (alone)     | "an upgrade keeps them": `site_title` went back to the default       |
| the sync's own default never gives way (alone)    | the same case: `EUR` stayed the default beside a non-default `IRR`   |
| a settings service re-exports `bootstrapInstance` | `role-lookups`: "a write with no actor is reachable from no request" |

## T71.7 — The recipe format: JSON Schema, inputs, step kinds (#1178)

`src/recipes/recipe.schema.json` (JSON Schema 2020-12, `schemaVersion: 1`) is the contract the four
first-party recipes, operators and later an AI write to. `src/recipes/types.ts` holds the types
T71.8's handlers will compile against, and `src/recipes/validate.ts` the check:
`validateRecipeText` (limits, then the parse, then the rest) and `validateRecipe` (the version,
the schema, the rules a schema cannot state, then everything again with each input at its default).
`src/recipes/inputs.ts` resolves placeholders; T71.8 calls it with the real inputs.

| AC  | Evidence (`test/unit/recipe-validate.test.ts`, `test/unit/recipe-schema.test.ts`)                                                                                                                                                   |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | The schema validates against the 2020-12 meta-schema and compiles in strict mode. Every `*.recipe.json` under `src/` validates (none yet; T71.9 adds four), and a fixture using all fifteen kinds and all seven input types passes. |
| 2   | `sql`, `code`, `http` (any case): "a recipe is data, and cannot run code, SQL or a request", at `/steps/N/kind` with the step's key. An unknown kind lists the kinds there are.                                                     |
| 3   | An undeclared input, an expression, a filter, spaces, a missing namespace; a placeholder in a boolean field; a country input standing for a percent (caught when the inputs are resolved at their defaults).                        |
| 4   | 🔒 A `user` step with `demo` false or absent, naming the step. A `password` on a user step is refused because the field does not exist.                                                                                             |
| 5   | A duplicate step key names the step it repeats.                                                                                                                                                                                     |
| 6   | `overrides: "shop#sample-products"` without `shop` in `requires.recipes`, and an override of the recipe itself.                                                                                                                     |
| 7   | 🔒 5 MB is refused **before** `JSON.parse` (a spy proves it is never called); 33 levels of nesting likewise, counted by a scan that ignores brackets inside strings.                                                                |
| 8   | `schemaVersion: 2`: "is 2; this instance supports recipe schema 1", and nothing else. A missing version says the same.                                                                                                              |

Beyond the ACs: the kinds and every kind's fields agree between the schema and the types, both
ways; every enumerated field (content and form field types, type kinds, form statuses, menu
layouts and link types, delivery types) equals the database's enum; and no property name in the
schema could carry a password, code or a URL to fetch.

**Decisions.**

- **One file**, each kind at `$defs/kind-<name>`, rather than `kinds/*.schema.json`: one file is
  what an editor, a generator or an AI prompt takes whole, as WordPress publishes its Blueprint
  schema ([data format](https://developer.wordpress.org/playground/blueprints/data-format/)).
- **The kind dispatches with `if`/`then` on a `const`.** Portable 2020-12 has no discriminator
  keyword; AJV's `discriminator` is OpenAPI's ([Ajv, JSON Schema](https://ajv.js.org/json-schema.html)),
  and a published schema that needs it validates nowhere else. The dispatch on a `const` is also
  what keeps the errors to the one branch that applies
  ([composition and discriminated unions](https://jsonic.io/guides/json-schema-composition-examples)).
- **`shippingMethod` is a kind.** A rate names a method and one method serves several zones.
- **Two places an input may stand**, inside text (as text) or as the whole value of a field that
  offers a placeholder (a country, a currency, a locale, a percent, an amount), where it takes the
  input's type. So `shop` can take `vatRate` into a tax rate without the format gaining
  expressions.
- **References are natural keys** (`<type>/<slug>`, `<taxonomy>/<slug>`, `{"asset": "logo"}`),
  because no id exists until the recipe is applied.

**For T71.8 and T71.9** (in their sections): a shipping zone and a tax rate have no natural key;
menu items link only by `href`; an input cannot change how many steps run, so `demo-users`' `count`
and `shop`'s `freeShippingRegion: none` need a shape decided in T71.9.

**Sabotage** (on committed code, restored with `git checkout --`, `sha256sum -c` OK): four breaks
at once, four tests red, each for its own:

| Broken                                                  | Red                                                  |
| ------------------------------------------------------- | ---------------------------------------------------- |
| the nesting check skipped                               | AC7, "nested too deep, before it is parsed"          |
| the second pass at the inputs' defaults skipped         | AC3, "the wrong type for its field"                  |
| the demo-only rule for `user` steps skipped             | AC4                                                  |
| a `sourceUrl` field added to `menu` in the schema alone | "gives each kind the fields its type has, both ways" |

## #1285 — Rich text was stored and served unsanitised (found in T71.8)

T71.8's AC8 asked that a recipe's rich text be "sanitised by the same path the admin API uses".
The path existed and sanitised nothing: a `richtext` value kept `<script>`, `javascript:` links
and `on*` handlers through every writer, and the API served them back.

- **Why:** M1 stored rich text raw because only trusted administrators wrote it (decision 3), and
  deferred sanitising as IDEA-1.1, then IDEA-M3.4. Organisations, roles as data and support
  sessions ended the assumption: one tenant's editor writes HTML that every frontend on the
  origin receives.
- **Wider practice:**
  - [OWASP's XSS cheat sheet](https://cheatsheetseries.owasp.org/cheatsheets/Cross_Site_Scripting_Prevention_Cheat_Sheet.html)
    asks for an allow-list sanitiser wherever HTML is accepted, and warns against modifying a
    value after it is sanitised.
  - WordPress filters post HTML through kses for everyone without `unfiltered_html`. On multisite,
    only a Super Admin keeps it
    ([PublishPress](https://publishpress.com/blog/capabilities/unfiltered-html-multisite-networks/)).

**Fix:** `src/services/fields/rich-text.ts` sanitises on write, inside the field registry's
`richtext` type.

- **Coverage:** every validated writer reaches it: the admin API, blocks, imports, translation
  jobs, `RICHTEXT` settings and recipes. A translation's write-back is cleaned again on its way in.
- **Library:** `sanitize-html`, already a dependency for notification templates.
- **Allowed:** its prose defaults, plus `img`, `del` and `ins`.
  - Links take http, https, mailto and tel; images take http and https only.
  - `class`, `dir` and `lang` are allowed everywhere; `style` only for `text-align`.
- **Not allowed:** iframes (a video is a `VIDEO` field), scripts, styles and forms.
- **Length:** the field's `maxLength` counts the stored, cleaned value.

**Tests:**

- `test/unit/rich-text-sanitise.test.ts`: eleven removals, nine allowed shapes kept byte for byte,
  idempotence, and the registry's stored value.
- `test/endpoint/admin/entries.test.ts`: create and patch through the admin API store the
  cleaned HTML.
- Every other test that writes a `RICHTEXT` field (159 cases) and the translation suites (280)
  are unchanged and green.

**Stated limits:**

- Rows already stored are not rewritten; each is cleaned on its next save (pre-1.0, no production
  data).
- No `unfiltered_html`-style bypass capability.

**Sabotage** (on committed code, restored with `git checkout --`, `sha256sum -c` OK): the
`richtext` type's `sanitizeRichText` argument removed, leaving the sanitiser itself intact. The
registry test and the admin API test went red, and only they: the sanitiser's own cases test the
function, which still worked, and the wiring is what the two red tests pin.

## T71.8 — The recipe engine: plan, apply, remove, and the ledger (#1179)

`src/recipes/engine.ts` plans, applies and removes a recipe. It works through fifteen handlers
(`src/recipes/handlers/`), one per step kind, grouped by the module that owns the kind. Each handler
calls the service the admin API calls, as the system, in the root organisation.

Two new models hold what happened:

- `RecipeApplication`: one per recipe id, with its version, inputs, required recipes, the steps
  done, and its status.
- `RecipeRecord`: every row a step created or changed, in order, with a sha256 of the row as the
  step left it.

`npm run data:recipe -- plan|apply <file> | remove <id>` is the command, until M74's CLI takes it
over.

| AC  | Evidence (`test/integration/recipe-engine.test.ts`, fixtures in `test/fixtures/recipes/`)                                                                                                                                                                                                                                                                                                       |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | On a bootstrapped instance, every step of `engine-site` plans `create`. A fingerprint of every row of every table is identical before and after: nothing was written, anywhere.                                                                                                                                                                                                                 |
| 2   | All sixteen rows, in order, by step, model and action, each resolving to the real row. Every history row of the apply has actor `SYSTEM:system` and the application id as its batch. One `recipe.applied` audit entry targets the application.                                                                                                                                                  |
| 3   | Applying the same recipe with the same inputs again reports every step `exists`, and the fingerprint does not move: not even the application's timestamps. With other inputs, it refuses rather than half-applying over the first ones.                                                                                                                                                         |
| 4   | The operator's title field allows ten characters, and the recipe's entry has more. `npm run data:recipe apply` exits 1. The application is `FAILED` at `page-long`, with the service's message. The setting before it stays recorded, and nothing after it ran. The operator widens the field, and the same command reports `site-title exists`, `page-long created`, `taxonomy-after created`. |
| 5   | The operator edits one page. `removeRecipe` keeps it `modified` and keeps what it stands on: the type (`in use: has 1 entries`), the type's fields, and the field definitions, which the service refuses. It removes the rest and restores both settings and the feature. Once the operator deletes their page, removing again finishes.                                                        |
| 6   | `engine-shop` requires commerce. With commerce disabled, every step plans `blocked`, and apply refuses with the fingerprint unchanged. An `optional` step of a disabled module plans `skipped`, and the same step without `optional` blocks.                                                                                                                                                    |
| 7   | 🔒 A demo recipe in production is refused, with nothing written; with `allowDemo`, it runs. The editor is verified, holds `editor` with no expiry, and its generated password verifies against the hash and appears nowhere in the ledger. The customer has no password. A deliverable address, or a `super_admin` role, plans `invalid`, and apply refuses.                                    |
| 8   | 🔒 A `<script>`, a `javascript:` link and an `onclick` in a rich-text field are gone from the stored entry. This holds because of #1285, above: the premise that the admin path already sanitised was false.                                                                                                                                                                                    |
| 9   | A hand-made menu with the recipe's slug plans `conflict`, and apply refuses with nothing written. With `onConflict: "skip"`, the step is skipped, the operator's menu is untouched, and removing the recipe leaves it.                                                                                                                                                                          |
| 10  | `engine-child` requires `engine-base`, which is applied first with the child's override: the footer is named from the child's input. It is recorded in the base's application. Removing `engine-base` is refused, naming `engine-child`; after the child is removed, the base comes out cleanly.                                                                                                |

Beyond the ACs:

- 🔒 A secret setting plans `invalid`: a recipe never writes one.
- A step refused halfway (a menu whose second item's link is refused) takes back its menu and first
  item, so the ledger holds nothing of it.
- A required recipe that cannot be found, and one that requires its requirer, are refused, and the
  cycle is named.
- A second run while one holds the lock is refused, apply and remove alike, with nothing written;
  once the lock is free, the same call runs.
- The shop's handlers write a product with its price, a shipping method, zone and rate, and a tax
  zone with its rate through the commerce services, and removing takes them all back.

**Decisions.**

- **Removal is guarded by content hashes, not trusted.** Drupal applies a recipe once and cannot
  revert it; that is still an open request
  ([drupal#3333076](https://www.drupal.org/project/drupal/issues/3333076),
  [recipes overview](https://project.pages.drupalcode.org/distributions_recipes/recipe.html)).
  D71.3 asked for removal, so each row is taken back only while it is as the recipe left it, and
  only when nothing the recipe did not make hangs off it.
- **Ledger ownership after a removal:**
  - A row an operator edited leaves the ledger: it is theirs now.
  - A row kept because it is in use, or refused, stays in the ledger, so removing again retries it.
- **One application per recipe id**, resumable. A re-run skips the steps done and continues at the
  failed one. It refuses other inputs rather than mixing two sets into one application.
- **An engine-wide advisory lock**, idiom C′ of `docs/concurrency-contract.md`. It is held by a
  transaction that does nothing else, so a run that dies releases it. It is `try`, not wait: a
  second run is told, not queued.
- **Roles:** a recipe's account takes a system role below `super_admin`, through the bootstrap's
  `grantSystemRoles`. The handler's ceiling is the rank check the system has no rank to make.
  `role-lookups`' reachability rule now allows `src/recipes/` beside `src/data/`, and still proves
  no request reaches either.
- **Removal services the admin API never needed:**
  - `removeContentType`, `removeTaxZone`, `removeTaxRate`;
  - `purgeDeletedEntry`, which refuses while anything a person or a sale made hangs off the entry.

  A content type with an entry in it, even a deleted one, cannot be deleted (`Restrict`), so a
  recipe's entries leave the trash too.

- **An entry's author may be null**, for content nobody authored. A sentinel id would break the
  `users` foreign key.

**Found during implementation:**

- #1285, above.
- `declared-status-reach` read comments as calls. A function's text ran to the next function, so
  `createContentTypeDef` "reached" `refuse` through the docblock above it, and
  `POST /admin/content-types` passed while declaring a 422 nothing produces. `error-reach.ts` now
  blanks comments before slicing (with the scanner `withoutComments` already had).
  - The 422 is removed. `spec:diff` reports it as `response-removed`: breaking to the comparator,
    not to a caller, and recorded in `docs/api-versioning.md`. **The merge request carries
    `breaking-change`.**
  - One exemption in `thrown-status-declarations` excused a 409 that only comment text produced;
    it is gone.
- The purge first lived in `entry.repository.ts`. Its `delete` made three unrelated queries there
  subjects of `survivor-sort-totality`, so it moved to `entry-purge.repository.ts`. Its grant count
  moved to `download-grant.repository.ts` (`download-grant-reuse`), and every new delete uses
  `deleteIfPresent` (`conditional-deletes`).

**Stated limits:**

- A shipping zone has no natural key, so it can never be a conflict: a second recipe's zone with
  the same name is a second zone.
- A welcome notification is queued for a demo account, as for any account an administrator
  creates, to an address no server delivers to.
- A recipe version with new steps adds them; one that changes a step already applied does not
  re-apply it (idempotent by step key, as the AC asks).

**Sabotage** (on committed code, restored with `git checkout --`, `sha256sum -c` OK): the hash
comparison in `takeBackRecord` removed. AC5 went red, and only AC5: removal reported itself complete,
because it had deleted the page the operator edited. AC2, run with it for the applied recipe, stayed
green.

## T71.9 — The first-party recipes: `corporate-site`, `shop`, `showcase`, `demo-users` (#1180)

Four recipes replace the seed's content. Each is a JSON document beside the module it belongs to,
shipped through the module's manifest (`contributes.recipes`) and read by id through
`src/recipes/first-party.ts`, which validates the set as one.

| Recipe           | File                                                     | Steps                |
| ---------------- | -------------------------------------------------------- | -------------------- |
| `corporate-site` | `src/modules/content/recipes/corporate-site.recipe.json` | 71 (80 after T71.10) |
| `shop`           | `src/modules/commerce/recipes/shop.recipe.json`          | 36                   |
| `showcase`       | `src/modules/content/recipes/showcase.recipe.json`       | 56                   |
| `demo-users`     | `src/recipes/demo-users.recipe.json`                     | 4                    |

| AC  | Evidence                                                                                                                                                                                                                                                      |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `first-party-recipes.test.ts`: the four, applied in order, read back with `seedStructure` and compared with the seed's pin. Thirteen paths differ, each declared with its reason (below); the comparison runs both ways.                                      |
| 2   | `recipe-shop.test.ts`: with the defaults, the featured product checked out to Berlin gives subtotal 320 000, shipping 0, net 262 295, VAT 57 705, total 320 000, EUR: the seed's pinned figures.                                                              |
| 3   | The same file, on an instance bootstrapped with `IRR`: `country: IR, vatRate: 10, freeShippingRegion: none` skips the EU zone, charges the home zone's 500, and taxes 10 % inclusive of goods and delivery, in IRR. The recipe names no currency.             |
| 4   | With only `content`, `shop` plans every step `blocked`; `corporate-site` applies with its five contact-form steps `skipped` ("the engagement module is disabled"), and no form exists.                                                                        |
| 5   | Each recipe's file: applied twice, the second reports nothing created and every table's rows hash the same.                                                                                                                                                   |
| 6   | Each recipe's file: applied then removed, every table is equal except the audit and change history, the ledger row (kept as `REMOVED`), a restored setting's `updated_at`, and, for accounts, the erased tombstones; the live accounts are exactly as before. |
| 7   | 🔒 `demo-users` (and `showcase`) in production are refused with nothing written; with `allowDemo`, staff get a password returned once that verifies and appears nowhere in the ledger, customers get none.                                                    |
| 8   | `neutrality:check` reads the four (tracked); `first-party-recipes.test.ts` also scans them with the denylist directly.                                                                                                                                        |

**The structural differences from the seed**, as the AC1 test declares them:

- `page` gains `about` and `contact` (en and fa): the menus always linked to them.
- Six products, four physical and two digital, instead of three physical.
- No Persian catalogue (products, brands, collections): the shop recipe is language-neutral; the
  showcase demonstrates translation on the site's pages.
- The product form loses the client's fields (item type, leather details, authentication and
  provenance, presentation, secure delivery, handle dimensions) and gains `product_kind` and
  `downloads`.
- `faq` and `dashboard_announcement` declare a `body`: the seed wrote one the entry service refuses.
- The intake form is `case-intake`: `GET /forms/:slug` refuses an underscore, so the seed's could
  never be fetched.

**Deliberately not ported:** the seed's Italian demo address, courier brands and "insured" copy,
private pickup (its flags are not in the recipe format), the UK and rest-of-world zones, UGC
reactions, a report and a public profile, an official admin reply, and the Persian translations of
labels (taxonomies, spec keys, shipping names), which the format has no kind for.

**Decisions.**

- **`when` on a step**, for `freeShippingRegion`: equality with a declared input, validated
  against it, planned `skipped` with the input named. No expressions, no loops, so `count` is
  dropped and `demo-users` makes four accounts.
- **Two kinds and a field**: `specForm`, `ugcPost` (demo only, written through the public UGC path
  as its author and moderated as the system without notifying), and an entry's `specs`.
- **The product form's order**: the reference minimum keeps positions 2, 3, 4, 6 and 24, and the
  recipe's fields fill the free positions around them in order.
- **A digital product delivers an image** from the kernel's placeholders, in a members-only
  downloads album: the buyer's grant opens it, nobody else can.
- **Recipes are module contributions**, like reference data. The registry refuses an invalid
  recipe, an id shipped twice, a module's recipe that does not require its module, and a required
  recipe nothing ships. The engine and the CLI use it by default.
- **`recipes/` is a module folder, not a domain.** `source-layers.ts` skips it, and a new case
  holds it to `*.recipe.json` files so no code can hide there from the layer guards.

**Found during implementation:** the seed wrote five things the services refuse (a GROUP as an
object, undeclared entry keys, a spec value on a disabled key, a form slug the API refuses, and the
product form's order). None is fixed in the seed, which T71.12 deletes; the recipes write what the
services accept.

**Stated limits:**

- `corporate-site` writes in the instance's default locale; its words are English placeholders.
- The showcase's albums for members and leads hold no file: the placeholders are images, and those
  albums take files.

**Sabotage** (on committed code, restored with `git checkout --`, `sha256sum -c` OK): the `when` check in `planStep`
disabled. Three shop cases went red, AC2 among them: with both zones created, the home country's
zone outranks the EU zone and a German address paid 500 for delivery, which is why the zones are
conditional. And a `hidden.ts` planted in `src/modules/content/recipes/`: the new source-layers case
named it.

## T71.10 — `installInstance()` and `upgradeInstance()` replace `seedInstance()` (#1181)

`src/data/install.ts` holds the two entry points M74's CLI will wrap. Each runs in named phases:
`schema`, `adopt` (upgrade only), `bootstrap`, `sync`, `secrets`, and `recipe:<id>` (install only).
A failure throws `InstallFailedError`, which names the phase and carries what the earlier phases
did.

Until M74 there are two scripts:

- `npm run data:install -- [--recipe <id>]… [--profile dev] [--allow-demo]`
- `npm run data:upgrade`

`npm run prisma:seed` and Prisma's seed hook are now the dev profile: the install plus the four
first-party recipes. `npm run demo` builds on the same install.

| AC  | Evidence (`test/integration/install-instance.test.ts` unless named)                                                                                                                                                                                                                                                                                                                                                                              |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | On two fresh databases, the old `seedInstance()` and `installInstance({ recipes: [] })` are snapshotted with T71.3's parity helper. Given the seed's own site name as the bootstrap input, only two things differ: the costing-policy row T71.4 already declared, and fourteen brand settings. With `corporate-site` applied as well, six remain: the legal identity and the phone number (the operator's to state), and the recipe's own words. |
| 2   | A copy of the migrations with one extra folder: install and upgrade both refuse with "Run migrations first", naming it, and write nothing. A copy missing the newest applied migration: "The database is newer than this build". The commands exit 1.                                                                                                                                                                                            |
| 3   | Through `upgradeInstance`: a system role's missing grant is converged back, the operator's renamed role is kept (`customised`), a default an older release wrote and nobody touched is updated (`defaultUpdated`), and a deleted tax class is not recreated (`deletedByOperator`).                                                                                                                                                               |
| 4   | After an install with `corporate-site`, an upgrade leaves the `users`, `role_assignments`, `password_history`, `recipe_applications`, `recipe_records` and `entries` tables byte for byte as they were.                                                                                                                                                                                                                                          |
| 5   | `demo-instance.test.ts`: the demo is built on `installInstance` with every first-party recipe. It walks every admin list, and all 7 cases pass.                                                                                                                                                                                                                                                                                                  |
| 6   | Each failure names its phase: `bootstrap` for no owner, `recipe:no-such-recipe` with the recipe before it reported, `schema`, and `adopt`. `runInstall` and `runUpgrade` return 1 and print the phase.                                                                                                                                                                                                                                           |

`install-seed.test.ts` is rewritten against the install, through `runInstall` with only the
operator's variables. It checks that the owner is normalised, the argon2id hash verifies, the owner
holds `super_admin` and has a dashboard, the developer is a separate account, the instance is
populated and its secrets exist, no password given is printed, and the warning names the variables
to remove.

**Beyond the ACs:**

- 🔒 A fresh install mints every provisioned secret, encrypted, and reports only their keys; a
  second run mints none.
- An upgrade adopts an instance the seed installed, where the operator made IRR the default and
  deleted EUR. The record holds its site title, locale and IRR, with the seed's admin as owner.
  The sync keeps IRR and does not bring EUR back. No account changes, and the next upgrade adopts
  nothing.
- An install on an installed instance syncs as an upgrade would, and applies only the recipes that
  are new.

**Decisions.**

- **Neither entry point migrates.** Migrating is the deploy's step, which M74 orders. The schema
  check compares the build's migration folders with `_prisma_migrations` in both directions:
  `migrate status` misses a migration that was applied and is absent from the build, which is the
  "code older than its database" case. A migration that failed halfway is named first.
- **Secrets on install and on upgrade.** They are never replaced, so a secret a later release adds
  exists from that release on.
- **Adoption** records the context the instance actually has, and its oldest active `super_admin`
  as owner, dated when that account was created. With no such account, upgrade refuses and says to
  install.
- **The demo's operator is bootstrap's owner.** Its password is generated and returned once, which
  replaces the demo's own account-making. It installs every first-party recipe with `allowDemo`,
  because a demo is a demo wherever it runs. Its audit log is no longer expected to be empty: it
  holds the install's own `recipe.applied` entries, which really happened.

**Found during implementation:**

- **Missing secret provisioning.** The new install never provisioned the instance's secrets. Only
  the seed did (`seedSettings`), and bootstrap does not. An instance installed without the seed
  would have run with no preview or webhook secret. Fixed here, by the `secrets` phase.
- **Brand settings.** `corporate-site` owed the brand settings D-003 gives it; AC1's comparison
  showed them. It now sets the logo, favicon, share image, tagline, contact address, copyright and
  social links. It deliberately leaves the legal identity, the governing law and the phone number,
  which are printed on invoices.
- **The seed hook.** Making `prisma/seed.ts` the dev profile pulled the application into
  `tsconfig.seed.json`, which lacks the Fastify type augmentations. The seed hook runs the install
  script instead, and `seedInstance()` stays only as the legacy the parity checks compare with.
- **The demo** now adds a public profile awaiting moderation. The neutral showcase no longer has
  one, and the demo's census found the screen empty.

**Operations:**

- The stage runbook installs with `npm run data:install -- --profile dev --allow-demo`, since the
  box runs with `NODE_ENV=production`.
- After a redeploy it runs `npm run data:upgrade`.
- The stage box was installed by the seed, so its first upgrade adopts it.

**Stated limits:**

- Recipes run on the application's client (`DATABASE_URL`), as the admin API does. The `client`
  given must name the same database.
- An adopted instance records the release that adopted it, not the one that installed it: that
  release was never written down.

**Sabotage** (on committed code, restored with `git checkout --`, `sha256sum -c` OK): adoption replaced by
`null`, and the schema check's reverse half emptied. Three cases went red: the adoption case (no
record, no adoption line), the commands' case (an upgrade of a database with no instance exited 0),
and the newer-database case.

## T71.11 — Tests re-homed onto reference data and fixtures (#1182)

A test that needs data now owns it. Reference data comes through the sync, the way an install
writes it. Demo data a test asserts on comes from a named fixture under `test/fixtures/`, which
states every value. Committed in batches, each with its per-file test counts from
`vitest list --json`, before (at `7784e422`) and after.

**The reset writes through the sync.** `resetDatabase()` restores the unit vocabulary, the stock
reasons, the numbering series and the default stock location through `syncReference()`
(`test/helpers/reference.ts`), so the test ledger holds what an installed instance's ledger does.
`seedOrderWorkflowForTest()` and `seedClaimWorkflowForTest()` sync the two workflows.

- **`src/data/reference/apply.ts` (new).** The helper takes definitions, not keys. Choosing
  definitions by key reads every module's manifest, and a manifest loads its module's routes and
  workers. Measured: importing `sync.ts` costs a test file **3.05 s**, and about 260 of the 817 files
  that reset the database never build the app. So the half of the sync that applies definitions moved
  to `apply.ts`, which imports no module, and `syncReferenceData` became the half that chooses them.
  No behaviour changed: `sync.ts` re-exports everything it exported.
- `applyReferenceData` refuses a list that puts a definition before one it depends on, before it
  writes anything.
- **Ledger writes are batched.** A created row's ledger entry is now written in one statement per
  definition (`recordCreated`) instead of one per row. A fresh install creates the division tree's
  thousands of rows.
- **Cost.** One reset measured **29 ms** before and **38 ms** after (30 resets, three runs each),
  because each definition is its own transaction. Suite wall time is under AC5 below.

| Batch 1: the reset and the six reference helpers   | Before | After |
| -------------------------------------------------- | -----: | ----: |
| `test/endpoint/admin/claims.test.ts`               |     55 |    55 |
| `test/endpoint/admin/inventory-vocabulary.test.ts` |     51 |    51 |
| `test/endpoint/media/local-upload.test.ts`         |     21 |    21 |
| `test/harness/db-reset-plan.test.ts`               |     18 |    18 |
| `test/integration/claim-effects.test.ts`           |     12 |    12 |
| `test/integration/inventory-units.test.ts`         |      5 |     5 |
| `test/integration/product-units.test.ts`           |      9 |     9 |
| `test/integration/reference-data-sync.test.ts`     |     11 |    11 |
| `test/integration/reset-leaves-no-rows.test.ts`    |      1 |     1 |
| `test/integration/upload-memory.test.ts`           |      2 |     2 |

The reset now leaves ledger rows. `reset-leaves-no-rows` declares them, derived from the same four
lists. `db-reset-plan` lists `reference_data_ledger` among the tables a reset leaves holding rows.
`reference-data-sync`'s AC1 counts only what the sync added. The parity helper's
`withoutRestoredRows` empties the ledger along with the rows. Otherwise the sync reads the missing
rows as deleted by an operator, and correctly does not bring them back.

**Found by the full run after batch 1, and fixed here:**

- **`claims.test.ts` had been red since T71.4.** It read the `cancel_claim` declaration from
  `prisma/seed/claims.ts` through `join(…, "prisma", "seed", …)`, and T71.4 moved the declaration to
  `src/services/order/claim/default-process.ts`. That form of the path escapes AC1's grep, so every
  batch also greps for `"prisma", "seed"`.
- **`local-upload.test.ts` depended on file order.** It wrote a grant against the literal
  `upl_default`. The parity tests delete every system policy, the sync recreates them under new ids,
  and the reset restores them by key. So in a worker that had run a parity file first, the literal
  failed the foreign key. Reproduced by running `reference-data-modules` and then `HEAD`'s version on
  one database. The test now looks the policy up by key.
- **`upload-memory.test.ts` AC 4 measured the collector.** It compares the heap held after two runs
  of 50 grants. The suite never exposed `gc()`, so its `globalThis.gc?.()` did nothing. The new reset
  leaves a little more garbage behind, a collection started landing inside the first run, and the
  test reported a 56 MB "difference", three runs out of three (`HEAD`: green three out of three).
  `vitest.config.ts` now passes `--expose-gc` to the workers. With a real collection both runs hold
  under 1 MB. The contrast case's floor loses a megabyte, because the collection also frees heap that
  existed before the measurement began: 32 KB on this run.

**Batch 2: the system roles.** `seedSystemRoles` → `syncReference(systemRoles)`, and `SYSTEM_ROLES`
from `src/services/authz/system-roles.ts`. The roles store also reconciles grants and records
history, so these files now exercise the path an install takes.

| Batch 2: the system roles                              |  Before |   After |
| ------------------------------------------------------ | ------: | ------: |
| `test/endpoint/roles/permission-endpoints.test.ts`     |      20 |      20 |
| `test/endpoint/roles/role-endpoints.test.ts`           |      30 |      30 |
| `test/endpoint/roles/role-guards.test.ts`              |      32 |      32 |
| `test/endpoint/roles/roles.test.ts`                    |      27 |      27 |
| `test/integration/capability-resolver.test.ts`         |      15 |      15 |
| `test/integration/migration-capability-grants.test.ts` |       8 |       8 |
| `test/integration/roles-as-data.test.ts`               |       7 |       7 |
| `test/unit/system-roles.test.ts`                       |      14 |      14 |
| **total**                                              | **153** | **153** |

**Batch 3: the rest of the reference data.** Each file syncs the definitions it depends on:

- `baseCurrency`, `commerceSettings`;
- the six settings definitions (`setting-reader-overlay` checks each case's group against all of
  them);
- `securitySettings`, `customerGroups`, `notificationTranslations`, `defaultNotificationChannel`;
- `tourFields` with `tourType`, `layoutPresets`, and `countries` with `divisions`.

`customer-groups`' "ships a single default group" deletes the rows **and** that definition's ledger
entries. Deleting only the rows would make the sync read the deletion as an operator's, and
correctly not bring the group back. `upload-policy-seed` checks the retired document settings
against every shipped setting (`shippedSettings()`) instead of the seed's source text.

| Batch 3: the rest of the reference data           |  Before |   After |
| ------------------------------------------------- | ------: | ------: |
| `test/integration/admin-currencies.test.ts`       |      17 |      17 |
| `test/integration/currency-registry.test.ts`      |      15 |      15 |
| `test/integration/exchange-rate-refresh.test.ts`  |      10 |      10 |
| `test/integration/order-close-sweep.test.ts`      |      18 |      18 |
| `test/integration/setting-reader-overlay.test.ts` |      21 |      21 |
| `test/integration/customer-groups.test.ts`        |      33 |      33 |
| `test/integration/i18n-notifications.test.ts`     |       6 |       6 |
| `test/integration/smtp-default-channel.test.ts`   |       2 |       2 |
| `test/integration/onboarding-tour.test.ts`        |      19 |      19 |
| `test/integration/layout-templates.test.ts`       |      13 |      13 |
| `test/integration/reference.test.ts`              |       5 |       5 |
| `test/endpoint/reference/countries.test.ts`       |       4 |       4 |
| `test/integration/upload-policy-seed.test.ts`     |      11 |      11 |
| **total**                                         | **174** | **174** |

**Batch 4: named fixtures for demo data a test asserts on (AC3).** Every value a test asserts
lives in the fixture, which states it. Method names are the fixture's own, and a test finds a
method through the ids the fixture returns, never by a title.

| Fixture                                             | What it states                                                                                                                                       | Carries the values of                                                  | Used by                                                                                                                                                                                                                                                                                                                                       |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test/fixtures/shipping.ts` `shippingFixture()`     | an EU union zone at 0, UK 4 000 / 2 500, the rest of the world 6 000 / 4 000, express, standard and pickup, the manual carrier                       | `seedShipping`                                                         | `shipping`, `admin-shipping`, `checkout`, `m6-e2e`, `address-division-compatibility`, `organization-of-a-created-row`, `payments-offline`, `payments-webhook`, `payments-zarinpal-return`, `wallet-checkout`, `sale-rule-panels`, `shipping-zone-division`, `admin/customer-tax`, `admin/wallets`, `checkout/_fixtures` (the checkout bundle) |
| `test/fixtures/tax.ts` `taxFixture()`               | the three classes (reference data), a catch-all `world` zone, VAT 22 % from the epoch                                                                | `seedTax`, renamed `VAT 22%`                                           | `admin-tax`                                                                                                                                                                                                                                                                                                                                   |
| `test/fixtures/catalog.ts` `catalogFixture()`       | the product type and its five fields (reference data), `brand` and `collection` types, and the attributes the catalogue tests filter and validate on | `seedCatalogTypes` (without `item_type` and `condition`: #1286)        | `catalog-model`, `catalog-public`, `catalog-collections`, `product-query`, `one-of-one-golden-master`, `public/catalog`, `storefront-narrowing`, `admin/entries`                                                                                                                                                                              |
| `test/fixtures/catalog.ts` `sampleCatalogFixture()` | three products over two brands and one collection, with their edges                                                                                  | `seedCatalogProducts`, same prices, colours, materials and memberships | `catalog-e2e`                                                                                                                                                                                                                                                                                                                                 |
| `test/fixtures/cases.ts` `caseFixture()`            | an intake form of three fields, `case_service` with its whole flow, one published service                                                            | `seedCases` (the form slug is now a valid one: `case-intake`)          | `case-e2e`                                                                                                                                                                                                                                                                                                                                    |
| `test/fixtures/relations.ts` `relationsFixture()`   | offering ← course inheritance, campus breadcrumb, author ← articles reverse                                                                          | `seedRelations`                                                        | `content-relations-e2e`                                                                                                                                                                                                                                                                                                                       |

`admin-dashboard-e2e` checks the starter layout through `bootstrapInstance`, which has given it
since T71.6: once, and not again on a second run.

| Batch 4: the named fixtures                                 |  Before |   After |
| ----------------------------------------------------------- | ------: | ------: |
| `test/endpoint/admin/customer-tax.test.ts`                  |      41 |      41 |
| `test/endpoint/admin/wallets.test.ts`                       |      38 |      38 |
| `test/endpoint/admin/shipping-carriers-and-methods.test.ts` |      87 |      87 |
| `test/integration/address-division-compatibility.test.ts`   |       5 |       5 |
| `test/integration/admin-shipping.test.ts`                   |       6 |       6 |
| `test/integration/checkout.test.ts`                         |       7 |       7 |
| `test/integration/m6-e2e.test.ts`                           |       2 |       2 |
| `test/integration/organization-of-a-created-row.test.ts`    |       6 |       6 |
| `test/integration/payments-offline.test.ts`                 |       5 |       5 |
| `test/integration/payments-webhook.test.ts`                 |       4 |       4 |
| `test/integration/payments-zarinpal-return.test.ts`         |      12 |      12 |
| `test/integration/sale-rule-panels.test.ts`                 |      10 |      10 |
| `test/integration/shipping-zone-division.test.ts`           |       4 |       4 |
| `test/integration/shipping.test.ts`                         |       8 |       8 |
| `test/integration/wallet-checkout.test.ts`                  |       7 |       7 |
| `test/integration/admin-tax.test.ts`                        |      20 |      20 |
| `test/endpoint/admin/entries.test.ts`                       |      71 |      71 |
| `test/endpoint/public/catalog.test.ts`                      |      32 |      32 |
| `test/endpoint/storefront/storefront-narrowing.test.ts`     |      16 |      16 |
| `test/integration/catalog-collections.test.ts`              |       5 |       5 |
| `test/integration/catalog-e2e.test.ts`                      |       1 |       1 |
| `test/integration/catalog-model.test.ts`                    |       5 |       5 |
| `test/integration/catalog-public.test.ts`                   |       5 |       5 |
| `test/integration/one-of-one-golden-master.test.ts`         |       1 |       1 |
| `test/integration/product-query.test.ts`                    |      15 |      15 |
| `test/integration/case-e2e.test.ts`                         |       6 |       5 |
| `test/integration/content-relations-e2e.test.ts`            |       2 |       1 |
| `test/integration/admin-dashboard-e2e.test.ts`              |       7 |       7 |
| **total**                                                   | **428** | **426** |

Two cases retired in this batch. Both tested the legacy seed's own idempotency, and both have a
stricter successor:

- `case-e2e` "seeds the case configuration idempotently": the showcase recipe sets up the case
  configuration ("sets up every demonstration it names") and its AC5 compares the whole database
  before and after a second apply.
- `content-relations-e2e` "re-seeding is idempotent": the same two showcase cases.

**Batch 5: the legacy seed's own tests, the parity checks, and the path mentions.**

- **Decided: AC2's equal counts apply to re-homed tests.** A test whose subject is the legacy seed
  itself (its idempotency, its demo copy, its parity with the sync, an upgrade of an instance it
  built) is retired. Each has a named successor below. A property that outlives the seed is
  re-homed and keeps its test. A fixture made only to keep a count would assert nothing.
- **Pins.** `reference-data-{kernel,modules}.test.ts` AC1 compared the sync with the seed. They now
  compare it with `test/fixtures/reference-data/{kernel,modules}.json`, through
  `toMatchFileSnapshot`, as `seed-structure.json` did. The pins were written by the run that still
  compared with the seed, and both comparisons passed on that run. So the pins are the seed's
  output, less exactly the declared differences:
  - kernel: the demo's thirteen brand settings;
  - modules: the starting costing policy and `seo_default_description`.
- **Why pin at all.** The sync moves every untouched row to a newer default on every upgrade, so a
  changed default reaches every instance that never edited it. The pin makes that a reviewed
  decision.
- **What the pin holds.** `pinText` sorts keys. The geography is stored as a row count and a
  digest: its rows are the vendored extract's, asserted one property at a time. A field named
  password, secret or token is written as `<secret>`. Two runs produce the same bytes.
- `install-instance` AC1 checks that an install writes exactly the union of the two pins, in the
  SMTP environment the kernel pin was taken in.
- **Adoption without the seed.** An instance the seed installed held everything an install writes,
  and neither the record nor the ledger. The case now builds it that way: install, then delete
  the two. The adoption line, the record, the kept rial and the unchanged users are asserted as
  before.
- **Appendix A frozen** (T71.12's sub-step, done here because AC1 needs it). `listSeedSteps` parsed
  `prisma/seed.ts` and is removed. `data:inventory` and the test hold the 49 rows to themselves:
  each appears once and names a destination. Section B is still derived from the migrations.
- **`installed-divisions.test.ts`** (was `seed-divisions`) runs every case on the sync. One case
  records a changed rule. The seed identified a province by its name, so a rename brought the
  source's row back beside it. The sync keys a province by its code, so a renamed province stays
  the only one. The statement counts are the store's: two reads on an unchanged tree, with the
  install's inputs given, and a first write is one insert per tier per thousand rows plus one for
  the ledger.
- `divisions.test.ts` holds the install's writer to the three levels, reading
  `src/services/reference/reference-data.ts`.

| Batch 5: the legacy seed's own tests, the pins and the path mentions |  Before |   After |
| -------------------------------------------------------------------- | ------: | ------: |
| `test/integration/recipe-shop.test.ts`                               |       6 |       6 |
| `test/integration/catalog-seed.test.ts`                              |       2 |       0 |
| `test/integration/content-seed.test.ts`                              |       2 |       0 |
| `test/integration/menu-seed.test.ts`                                 |       2 |       0 |
| `test/integration/settings-seed.test.ts`                             |       2 |       0 |
| `test/integration/seed-structure.test.ts`                            |       4 |       0 |
| `test/integration/seed-i18n.test.ts`                                 |       4 |       0 |
| `test/integration/developer-seed.test.ts`                            |       8 |       0 |
| `test/integration/seed-divisions.test.ts`                            |      14 |       0 |
| `test/integration/installed-divisions.test.ts`                       |       0 |      14 |
| `test/integration/admin-i18n-ux.test.ts`                             |       8 |       9 |
| `test/integration/account-security-e2e.test.ts`                      |       2 |       3 |
| `test/integration/reference-data-kernel.test.ts`                     |      11 |      10 |
| `test/integration/reference-data-modules.test.ts`                    |      15 |      14 |
| `test/integration/install-instance.test.ts`                          |      12 |      12 |
| `test/integration/recipe-corporate-site.test.ts`                     |       4 |       4 |
| `test/endpoint/admin/divisions.test.ts`                              |      56 |      56 |
| `test/endpoint/_meta/text-files.test.ts`                             |       2 |       2 |
| `test/endpoint/_meta/stored-authz-strings.test.ts`                   |       9 |       9 |
| `test/endpoint/admin/claims.test.ts`                                 |      55 |      55 |
| `test/integration/inventory-items.test.ts`                           |      12 |      12 |
| `test/unit/typecheck-coverage.test.ts`                               |       6 |       6 |
| `test/unit/no-client-brand.test.ts`                                  |       6 |       6 |
| `test/unit/neutrality.test.ts`                                       |      45 |      45 |
| `test/unit/data-lifecycle-inventory.test.ts`                         |       9 |       9 |
| **total**                                                            | **296** | **272** |

| Retired                                                                                                                | Successor                                                                                                                                                                                                                       |
| ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `catalog-seed` ×2 (idempotent; three products through the API)                                                         | `recipe-shop` "builds a shop…" and AC5; the catalogue API: `catalog-public`, `catalog-e2e`                                                                                                                                      |
| `content-seed` ×2 (idempotent; header, footer, home, journal through the API)                                          | `recipe-corporate-site` "builds a site…" and AC5; an image field's `/media` URL: `content-media`                                                                                                                                |
| `menu-seed` ×2 (header and footer through `/menus?slugs=`; idempotent, edits kept)                                     | `recipe-corporate-site` (6 and 13 items) and AC5; the endpoint: `menu-public`, `menu-slug-cap`                                                                                                                                  |
| `settings-seed` ×2 (branded baseline through `/settings`; idempotent, edits kept)                                      | `recipe-corporate-site` (the brand settings, and the legal identity left alone: added in this batch); `/media` URLs: `settings-public`, `m4-e2e`; the sync keeps an edit: `reference-data-sync`                                 |
| `seed-structure` ×4                                                                                                    | `first-party-recipes` AC1 (against the frozen `seed-structure.json`); every recipe's AC5; the featured product's money: `recipe-shop` AC2                                                                                       |
| `seed-i18n` ×3 (fa sisters; coverage; idempotent)                                                                      | `recipe-showcase` (every routable entry's fa sister) and AC5                                                                                                                                                                    |
| `seed-i18n` "self-registers the i18n.coverage widget"                                                                  | **moved** to `admin-i18n-ux`                                                                                                                                                                                                    |
| `developer-seed` ×6 (creation, generated password, promotion, collision, strong password; the derived default address) | `bootstrap` (a named developer, the password shown once, a promoted account's password kept, the owner's address refused, the policy's strength). The derived address is gone on purpose: T71.6 names the developer or has none |
| `developer-seed` "merges `developer: required` into a pre-existing policy"                                             | none needed: the shim ran on every seed run since M26, so every instance that exists carries the key, and the sync leaves an operator's policy alone by design                                                                  |
| `developer-seed` "seeds `developer: required`…"                                                                        | **moved** to `account-security-e2e`, on the security reference data                                                                                                                                                             |
| `reference-data-kernel` and `reference-data-modules` "changes nothing on an instance the old seed built"               | each file's "changes nothing on a second sync"; a row that predates the ledger: `reference-data-sync`; adoption: `install-instance`                                                                                             |

Counts: 16 056 tests before, **16 030** after. The 26 are the 24 retirements of batch 5 and the two
of batch 4, each with its successor above. `installed-divisions` is `seed-divisions` renamed, and the
two moved cases each add one where they landed.

**AC1.** `git grep "prisma/seed" -- test` and `git grep '"prisma", "seed"' -- test` both print
nothing.

**AC4, sabotage-verified on the committed recipe.** The home page's title in
`src/modules/content/recipes/corporate-site.recipe.json` was changed from "Home" to "Start here"
(sha256 recorded first), and every test that applies a recipe, reads a recipe file or walks the demo
instance ran: 23 files, 264 tests. **None failed**, the recipe's own test included, because no test
asserts a word of the recipe's copy: they assert its structure, its settings and its idempotency. A
probe through `loadFirstPartyRecipe` confirmed the run read "Start here", so the zero is not a
sabotage that never reached the tests. Restored with `git checkout --`, and `sha256sum -c` passed.

**AC5, wall time.** Three full runs on this machine, five workers, from the first file's start to the
last file's end:

| Run                        |  Tests |    Wall |
| -------------------------- | -----: | ------: |
| `7784e422` (before T71.11) | 16 056 | 1 471 s |
| batch 1                    | 16 057 | 1 475 s |
| batches 1 to 5             | 16 030 | 1 519 s |

- `docs/performance-budget.md` states no noise band for the suite's wall time, so this states the
  evidence instead of a verdict against a band.
- **The files this task changed got faster:** 332 s of worker time before, 316 s after.
  `install-instance` went from 40 s to 24 s, and the retired seed tests took 21 s.
- The 48 s excess is in files this task did not touch. Sixteen of them each took about three times
  as long as before (about 6 s to about 21 s), all within the same six minutes of the run. That is
  213 s of worker time, 43 s of wall over five workers: contention on the machine, not a cost of the
  change.
- The M71 gate's run is the third sample of this tree, and its time goes in the gate section.

## T71.12 — The legacy seed removed; `docs/data-lifecycle.md` (#1183)

There is one way to put data into an instance now, and one page that explains it.

- **`prisma/seed/` and `prisma/seed.ts` are deleted** (35 files, 4 092 lines with
  `tsconfig.seed.json`). Nothing imported them after T71.11. The geography they read moved to `src/services/reference/` in T71.3.
- **`tsconfig.seed.json` is deleted.** After the seed, `prisma/**/*.ts` is only the dummy
  generator's factories, and those are the scripts' code: `tsconfig.scripts.json` includes
  `prisma/factories/**/*.ts`, and `typecheck` runs three configs, not four.
  `typecheck-coverage` still finds every TypeScript root covered.
- The lint entries, the `test-impacted` full-suite rule and the root `tsconfig.json` no longer name
  the seed. `prisma/factories/**` takes the seed's place in the lint block, since
  `check:changed` names a changed factory explicitly and a file with no configuration is a warning.
- Source comments that pointed at a seed file now point at what replaced it.

**`docs/data-lifecycle.md` (new).** The four layers and which one a row belongs to; the commands;
adding reference data, step by step, with what a later release may change; a recipe, field by
field (the top level, a step, the kinds, references and inputs), with an example; applying a file
recipe as an operator; what never happens on upgrade; and test data. `docs/modules.md` §6 links to
it.

**AC2, done once and kept.** `test/fixtures/recipes/events.recipe.json` was written from the page
alone: two fields, a routable `event` type and an `events` menu with a nested and an external item.
`test/contract/data-lifecycle-page.test.ts` runs it through the command the page gives an operator,
as a file: `plan` writes nothing, `apply` creates the type with its fields in order and the menu
with its tree, and `remove` leaves every table as it was but the bookkeeping ones. The same file
reads the page's own examples from the page: the example recipe validates and has one content type
and one menu, the reference-data example matches `stockReasons` as the code declares it, and every
`npm run` the page names exists. The precedent is `modules-page.test.ts` (T70.9).

**AC3.** The breakdown says `DEMO-DUMMY-`. M69 T69.4 made the prefix `ORD-DUMMY-` (the neutral
order prefix), one constant the factory writes and `--clean` deletes by. The generator test now
writes generated orders beside two real ones, one in the instance's format and one whose number
merely contains `DUMMY`, and `--clean` leaves exactly the two.

**Found and fixed: the secret-rotation runbook reset no password.** `docs/runbooks/rotate-secrets.md`
told an operator to change `ADMIN_PASSWORD` and run `npm run prisma:seed`, because `seedAdmin`
re-hashed it on every run. T71.6 ended that on purpose, since a deploy that re-ran the seed reset the
owner's password. So the runbook's step would have succeeded, printed that the instance was already
bootstrapped, and left the old password in place. It now says to change the password through the
account, `PATCH /admin/auth/me` (it needs the current password and ends every other session), or
`POST /admin/auth/password-reset`. `.env.example`, the `Dockerfile` and `docker-compose.yml` had
the same stale seed wording (`npm run seed` never existed).

| AC  | Result                                                                                    |
| --- | ----------------------------------------------------------------------------------------- |
| 1   | `prisma/seed*` gone; `tsconfig.seed.json` removed; `typecheck` green on the three configs |
| 2   | `events.recipe.json` from the page, applied and removed through `data:recipe` (above)     |
| 3   | `--clean` removes only generated orders, against a database holding real ones             |
| DoD | The owner reads the page in this MR                                                       |

- **Other places that described the seed as current**, corrected: `.env.example` (the variables
  are read by `data:install`), the `Dockerfile` and `docker-compose.yml` (`npm run seed` never
  existed), `README.md` (why the secrets come before the install), and the two endpoint scenario
  notes that named the seed as a writer of `divisions` and as the home of the return process.

**Verified:** `typecheck` (three configs), `lint`, `format:check` on every changed file,
`gen:bundles:check`, `gen:modules:check`, `neutrality:check`, `data:inventory`; the tests under
`test/endpoint/_meta`, `test/unit`, `test/contract`, `test/harness` and `src`: 387 files,
4 227 tests, none failed; `dummy-generator` and `data-lifecycle-page` on their own.

**Sabotage-verified after the commit** (`8856b24b`, each restored with `git checkout --` and a
matching sha256):

- The page's example step `"kind": "menu"` → `"menus"`: only "shows a recipe the schema accepts"
  failed.
- The page's `converge: ["kind", "isSystem"]` → `["kind"]`: only "shows a reference-data definition
  as the code declares it" failed.
- One `npm run data:sync` → `data:synch`: only "names only commands the package has" failed.
- `--clean`'s order predicate widened from the prefix to `contains: "DUMMY"`: `dummy-plan`'s "only
  ever matches rows the factories tagged" and the new database case both failed. The second
  reported `ORD-2026-DUMMY-1`, the real order, deleted.

## IDEA-71.1: a password somebody else set is changed at its first use (#1184)

Done here, because it is a baseline security requirement and not polish. OWASP ASVS 5.0
requirement 6.4.1 is Level 1: system-generated initial passwords _"expire after a short period of
time or after they are initially used. These initial secrets must not be permitted to become the long
term password."_
([ASVS 5.0, V6](https://github.com/OWASP/ASVS/blob/master/5.0/en/0x15-V6-Authentication.md)).
Bootstrap's generated password, printed to a terminal or a deploy log, became exactly that.

- **Which accounts.** `users.password_change_required` is set when bootstrap generates the password,
  and when an administrator promotes an account and so chooses its password. That second case
  includes the demo recipe's staff. It is cleared by the holder's own change (`PATCH /admin/auth/me`)
  or reset. A password the operator chose for their own account, and every account that exists
  today, is unaffected.
- **The session.** The first sign-in succeeds and the profile says `passwordChangeRequired: true`.
  Until the change, `authenticateAdmin` answers 403 `PASSWORD_CHANGE_REQUIRED` on every route
  except `GET` and `PATCH /admin/auth/me`. It runs after the session check, so a revoked session is
  still a 401.
- **Not the expiry path.** An expired password (M34 T34.4c) is refused at sign-in and recovered by
  email. A fresh install may have no mail, which would lock out the only owner.
- **The same password is not a new one.** `assertPasswordAcceptable` now refuses the account's
  current password, whatever the reuse window. The window may be 0, and a generated or promoted
  password never entered the history, so "changing" it to itself would have kept it for good.
- **Found and fixed on the way: ten routes did not declare their 403.** Five `export-presets` and
  five `export-schedules` routes run `authenticateAdmin`, which answers 403 to a signed-in account
  that is not an administrator, and they declared 401 only. `docs.test.ts` now holds every
  cookie-secured `/admin` operation to a declared 403.
- `spec:diff` against `8856b24b`: 13 additive changes, none breaking. The behaviour change for a
  panel is recorded in `docs/api-versioning.md`, with the reason.

| Scenario                                                                                  | Test                                    |
| ----------------------------------------------------------------------------------------- | --------------------------------------- |
| bootstrap: generated → must change; chosen → not; a generated developer → must change     | `bootstrap.test.ts` (three cases)       |
| signs in, profile says so; reads, writes and `/admin/me` refused; own account readable    | `initial-password.test.ts` S1–S3        |
| the current password is not a new one, and nothing changes                                | S4                                      |
| a change lifts it for the same session; the old password no longer signs in               | S5                                      |
| a reset lifts it                                                                          | S6                                      |
| a promoted account must choose its own; one whose password is its own is never restricted | S7, S8                                  |
| a promotion opens the door only after the promoted person's own change                    | `admin-users-privileged.test.ts` S1, S3 |

**Sabotage-verified after the commit** (`470c0df9`, each restored with `git checkout --` and a
matching sha256):

- The gate in `authenticateAdmin` disabled: `initial-password` S2 and S7 failed.
- The current password accepted as a new one: S4 failed.
- Promotion no longer marking the account: S7 and `admin-users-privileged` S1 and S3 failed.
- Bootstrap no longer marking a generated password: the two `bootstrap` cases that generate one
  failed.

## IDEA-71.2, IDEA-71.3, IDEA-71.4: deferred, each with its reason (#1185, #1186, #1187)

- **IDEA-71.2, `GET/POST /admin/recipes`: deferred to the panel.** P1's OD11 says the admin panel's
  location and shape are the owner's, and no task presumes either. These endpoints would presume
  both: whether an apply runs inside the request or as a job with progress, and whether a recipe
  arrives as an upload or from an AI step. Operators get the same engine through M74 T74.6's
  `quarkino recipe list|plan|apply|remove`.
- **IDEA-71.3, recipe export: deferred to 1.x, where the breakdown placed it.** Its workflow is
  "shape the structure in the panel, then export it as a project's recipe". Before the panel exists,
  the structure is written by hand or by a recipe already, and an export has nothing to capture that
  a file does not hold. It becomes worth building with the panel or with AI authoring
  (IDEA-P1.2).
- **IDEA-71.4, recipe diff: deferred until recipes can be upgraded.** The engine creates and removes,
  and never updates an applied row (D-003). A diff of a newer version would report changes nobody
  can apply, so it belongs with a recipe-upgrade design, which D-003 deliberately leaves out.

Each issue carries its reason, and stays open in `status::backlog`.

## Gate after M71

Run on `470c0df9` in a clean worktree: **12 of 13 steps green**. The suite: 1 202 files,
**16 033 passed and 11 skipped** of 16 044, in 1 399 s.

- **`spec:diff` fails as intended.** Its one breaking change is T71.8's 422 removal from
  `POST /admin/content-types`, which has its row in `docs/api-versioning.md`. This MR carries the
  `breaking-change` label for it.
- **Its two "unclassified, review by hand" operations were reviewed.** Both are M69 wording, and
  neither changes the contract: `POST /cart/gift`'s summary lost a client word, and
  `POST /me/security/2fa/setup`'s example `otpauthUri` names the neutral issuer.
- **The third wall-time sample for T71.11 AC5:** 1 399 s on this tree, against 1 471 s before
  T71.11 and 1 519 s after it. The 48 s excess did not recur.

## T72.1 — The contribution protocol: slots, compose, freeze, and a generated catalogue (#1189)

One mechanism for every registry M72 opens. A reviewer reads `src/modules/compose-registry.ts` once
to know how all of them compose.

- **`src/modules/contributions.ts`**: `Contributions`, one optional readonly list per slot (the
  manifests' `contributes` is this type), and `SLOT_CATALOGUE`, every extension point the core has
  or will have: its entry type, where it is defined, open or planned, its task and its contract
  test.
- **`composeRegistry(spec, units)`**:
  - the kernel's entries first, then each enabled module's in the selection's dependency order;
  - each entry checked again by its registry's own `define*`, failing with the unit, the slot and
    the key;
  - one key with two owners fails naming both, with no override by position (vendure#5200);
  - the result is frozen, and a push throws.
- **Once per selection, at boot.** `composeUnits` composes every open slot. `buildApp` and
  `startWorker` call it before they serve anything, so a refused contribution stops the boot.
- **Per app, as features are (M70 T70.6).** A request carries its app's composition, code outside a
  request reads the process's, and with nothing composed a registry answers with every entry the
  core has.
- **`src/modules/composed.ts` imports no manifest.** A manifest loads its module's routes and
  workers, and a registry read from a service must not pay that (T71.11's `apply.ts` lesson).
- **A manifest may fill only an open slot.** `copyContributions` copied `referenceData` and
  `recipes` by name, so a third slot would have been dropped in silence. It now copies and freezes
  every list, and refuses a slot that is not open, naming the ones that are.

**The first slot: `preferences`.** Each preference belongs to the module whose events it silences:
`notifications.order_updates` to commerce, `notifications.community_replies` to engagement. With
content alone, `GET /me/preferences` lists neither. `preferenceDefinitions` was an array built at
import. It is now a function over the composition, with its checks (events exist, none protected,
one switch per event) run once per composition.

**`docs/extension-points.md`** is generated by `npm run gen:extension-points`. It covers every slot
in M72's table: open or planned, its task, its contract test, and each open slot's entries with
their owners. `gen:extension-points:check` joins the gate's generators group, so the gate has
**14** commands.

**Registries read at import time (the task's risk item), inventoried:**

- **Every barrel builds its map at module load** (`const REGISTRY = buildRegistry(...)`), so each
  one's lookups become reads of the composition in the task that opens it.
- **Three export an array computed at import**, and their consumers read it as a value:
  - `dashboardWidgets` (T72.2), read by `widgets/index.ts`;
  - `notificationEvents` (T72.3), read by `notification-preferences.service`,
    `event-admin.service`, `events/sync.ts` and `events/index.ts`;
  - `fieldTypes` (T72.3), read by `fields/index.ts`.
- **No module-level constant elsewhere is built from a registry read** (searched for
  `const X = all…()` and the three arrays).

| AC                                                                | Test                                                                                                                   |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 1 kernel-then-module order, frozen                                | `extension-points.test.ts` "holds the kernel's entries, then each module's…"                                           |
| 2 a `define*` refusal names unit, slot, key                       | "refuses an entry its registry's define* would refuse…"                                                                |
| 3 one key, two owners, both named                                 | "refuses one key from two owners…" (kernel vs module, module vs module)                                                |
| 4 a disabled module's entries absent                              | "leaves a disabled module's entries out"; `GET /me/preferences` with content alone                                     |
| 5 the page lists every slot and owner; the check fails when stale | "catalogues every slot on the page…"; the gate's `gen:extension-points:check`                                          |
| 6 composed once per process                                       | "composed each slot once, at boot, however many requests read it"; `worker-start` "composes every open registry once…" |

**Verified:** `extension-points.test.ts` 11 cases, `worker-start.test.ts` 8 (one new), the two
preferences suites 45, `preference-registry.test.ts` 18, `module-registry.test.ts` 19 (two new). With `test/unit` and the meta suites:
304 files, **3 121 passed**. Lint and all three typechecks are clean; `gen:extension-points:check`
and `gen:modules:check` pass.

**Sabotage, each on the committed code, restored with `git checkout --` and its hash checked:**

- **`composeRegistry` accepts a second owner:** "refuses one key from two owners" fails
  (`expected [Function] to throw`), and nothing else does.
- **`copyContributions` skips a slot that is not open:** the new "refuses a slot that is not open"
  case in `module-registry.test.ts` fails. That guard had no test until this task's sabotage pass.
- **The preference registry ignores the composition:** `GET /me/preferences` with content alone
  (AC4) and the worker's composition (AC6) both fail.

## T72.2 — The back office's registries, opened (#1190)

Eight registries become slots: `navGroups`, `adminSearch`, `bulkActions`, `dashboardWidgets`,
`reports`, `exporters`, `importers` and `assistActions`. An instance's back office now holds what its
kernel and its enabled modules contribute. With content alone, nothing of commerce or engagement is
listed anywhere.

**Who owns what.** Each unit's part is `src/modules/<id>/back-office.ts`, spread into its manifest.
The owner of an entry is the unit that mounts its screen or owns the data it reads:

| Unit       | Sidebar                  | Search                     | Widgets                       | Reports                                                                    | Files                                                    |
| ---------- | ------------------------ | -------------------------- | ----------------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------- |
| kernel     | overview, people, system | users, media               | users, security, system, i18n | notifications (2)                                                          | —                                                        |
| content    | content                  | entries, terms, spec forms | content                       | block usage, reading depth, short links                                    | entries and redirects, both ways; the six assist actions |
| commerce   | commerce                 | orders, coupons            | sales, commerce               | tax, sales, stock, prices, demand, people (2), returns, membership, margin | prices, customers, orders, order lines, stock movements  |
| engagement | engagement               | submissions, cases, posts  | leads, cases, posts           | —                                                                          | form submissions (export only)                           |

Three entries crossed an owner line and were split where they are defined, not moved:

- the users bulk action `set_customer_group`, which goes to commerce: a customer group is commerce's;
- the label bulk actions, one set per labelled resource, each going to its resource's owner (`labelBulkActionsOn`);
- `catalog.block_usage`, which goes to content, while the other three catalog reports go to commerce.

The customer export and the two people reports read orders, so they are commerce's.

**How a registry reads its slot** (`src/modules/composed.ts`):

- **`composedDerived(slot, all, build)`** builds once per composition. `build` is the registry's own
  builder, with its guards and their messages.
- **`composedMap`** is the keyed form most registries use.
- **The core's own order.** A registry answers with the core's entries in the order the core lists
  them, and an outside module's after them. The composition itself runs kernel, content, commerce,
  engagement, which would have reordered the widget, report and export catalogues.
- **`all` is every entry the core has.** It is what answers where nothing was composed (a script, a
  unit test), and a contract test holds it equal to the composition of every module, by identity.
- **The `addTest*` seams work over any composition,** as an overlay, instead of mutating one map.

**What the composition now checks at boot** (`compose-registry.ts`):

- **`check`** runs a rule over the whole composed list. The one user so far: a nav item key is unique
  across every unit's groups.
- **`validate(entry, composed)`** can look up an entry of a slot composed before it. An importer
  whose exporter no composed unit contributes stops the boot, naming the unit, the importer and the
  exporter.
- **`defineImporter(def, exporter?)`** now resolves among every exporter the core _defines_, enabled
  here or not, so being well formed no longer depends on the modules running. A module outside the
  core passes its own exporter.

**A disabled module's surfaces:**

- **AC3.** `GET /admin/dashboard` gains `unavailable`: each saved tile whose widget is not installed,
  with its key and title. It is always present and additive. The read never rewrites the layout, so
  re-enabling the module puts the tile back where it was. A tile whose feature is off, or whose
  capability was revoked, stays hidden as before (#807).
- **AC4.** A scheduled export of an exporter the instance does not run is `SKIPPED` with the reason
  on the run. It used to fail on every firing (`requireExporter` threw a 404 inside the worker). The
  schedule stays enabled and resumes with its module. Report schedules already did this (M59 T59.3
  AC6).
- **Found here:** `GET /admin/export-schedules` called `requireExporter` inside its filter, so one
  schedule of a missing exporter made the whole list a 404. That schedule is now left out, as the
  catalogue leaves its exporter out.

**Decisions:**

- **The definitions stay where they are.** Ownership is the manifest's, and moving 60 files into
  `src/modules/<id>/` would have been churn with no reader. The kernel still imports every
  definition for its uncomposed fallback, and the contract test keeps that list and the manifests
  from drifting apart.
- **`dashboardWidgets`,** the array computed at import that T72.1's inventory named, is gone; its one
  reader uses `allWidgets()`.
- **Filed, not done: IDEA-72.3 (#1287).** A sidebar group is one unit's, items and all. A module
  cannot add an item to another unit's group, and the kernel's media item sits in content's group.
  Every first-party selection includes content, so nothing is lost today.

| AC                                                                             | Test                                                                                                                                                                                           |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 every module: exactly today's entries, bodies byte-identical                 | `back-office-slots.test.ts` "the manifests contribute exactly the entries the core has" and "answers in the core's order" (×8); 17 responses captured before and after, byte for byte the same |
| 2 content alone: no commerce or engagement entry                               | "holds the kernel's and content's entries, and none of commerce's or engagement's" (×8); "lists no commerce or engagement entry on the back office's own screens"                              |
| 3 a saved tile of a disabled module: shown without it, reported, not rewritten | "reports a saved tile of a module it does not run, and leaves it saved"                                                                                                                        |
| 4 a scheduled export of a disabled module: skipped and reported                | `export-schedules.test.ts` "skips each firing with the reason…", "leaves the schedule out of the list"                                                                                         |
| 5 🔒 a contributed search provider is capability-filtered                      | "runs a contributed search provider through the capability filter the core's use"                                                                                                              |

**Verified:** `back-office-slots.test.ts` 29 cases, `export-schedules.test.ts` 32 (two new). A sweep of
every test touching the eight surfaces, plus `test/unit`, the meta suites, `test/contract` and `src`:
502 files, **6 038 passed**. Lint, all three typechecks, and the five generator checks are clean.

**Sabotage, each on the committed code, restored with `git checkout --` and its hash checked:**

- **The registries answer in composition order:** six of the eight "answers in the core's order"
  cases fail. The sidebar re-sorts by each group's declared order, and the assistant has one owner,
  so those two stay green, correctly.
- **The composition skips the importer's pairing check:** "an importer without its exporter" fails.
- **The layout drops the report of an uninstalled tile:** AC3 fails.
- **The firing asks `requireExporter` again:** AC4's first case fails.
- **The search registry stops filtering by capability:** AC5 fails.
- **Commerce's manifest drops its margin report:** both of AC1's report cases fail.

## T72.3 — The domain registries, opened, and the rule for what data names (#1191)

Eight more slots: `notificationEvents`, `fieldTypes`, `contentFilters`, `salePanels`,
`reminderScanners`, `sitemap`, `orderEffects` and `claimEffects`. These are the registries that stored
data names by key, so each comes with the rule the breakdown set: **a key stored for a disabled module
is kept, never deleted, and a read that meets it degrades instead of failing.**

**Who owns what** (`src/modules/<id>/domain.ts`, spread into each manifest):

| Slot                                                    | kernel                                                                                                                | content                     | commerce                                                                                                    | engagement                              |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | --------------------------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| notification events (120)                               | 54: accounts, auth, the instance's ops, organisations, remarks, reports, the timeline, the erasure notice, automation | 4: entries                  | 47: orders, the paid-order ops alert, wallet, carts and stock, catalogue, returns and invoices, memberships | 15: forms, the newsletter, cases, posts |
| field types (19)                                        | all                                                                                                                   | —                           | —                                                                                                           | —                                       |
| content filters (13)                                    | —                                                                                                                     | `fields`                    | the twelve catalogue filters                                                                                | —                                       |
| sale panels, reminder scanners, order and claim effects | —                                                                                                                     | —                           | all                                                                                                         | —                                       |
| sitemap contributors (3)                                | —                                                                                                                     | all (content mounts `/seo`) | —                                                                                                           | —                                       |

Three event files crossed an owner line and were split where they are defined:

- `privacy.erasure_deferred` goes to the kernel, out of `claim.events.ts`;
- the five `automation.*` events go to the kernel, out of `content.events.ts`, since i18n and usage tracking send them;
- `order.paid.ops` goes to commerce, out of `ops.events.ts`.

**How each registry reads its slot.** The mechanism is T72.2's `composedMap`/`composedDerived`.
It now maps an entry to a resolved value (the events), and the two new arrays computed at import
became accessors: `allNotificationEvents()` and `allFieldTypes()`. Three registries registered by
side-effect import: the two effect registries and the reminder scanners.

- `define*` still records each entry, which is what answers where nothing was composed.
- Each file now also exports its own list, which commerce contributes.
- A lookup reads the composition where one exists.
- A pure validator (`assertEffectDefinition`, `assertReminderScanner`) is what the composition
  re-checks, since re-registering would throw a duplicate.

**The composition checks more at boot:**

- a preference whose silenced event is not composed with it is refused;
- the sale panels' rules (field keys unique across panels, dependencies, features) run over the
  composed list. The features are those of the composed units, not the process's;
- a field type offered on a surface whose storage is an enum is refused.

**The stored keys, per registry (the DoD's inventory), and what a read does when its entry is not here:**

| Registry                   | Stored in                                                                                                                                                                                                                                                                             | When the entry is not composed                                                                                                                                                                                                     |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| notification events        | `notification_events.key` (and, cascading, routes and templates); `notification_deliveries`, `notification_digest_items`, `notification_reminders.event_key`; `user_notifications.kind`; transitions' `post.notify:<event>`; users' `preferences` via the preference that silences it | `notify()` ignores it with a warning; digest and delivery skip it. **Changed:** the operator's catalogue does not list it, and a read by key is a 404. The kernel's reference data keeps its rows and keeps them current.          |
| field types                | `profile_field_definitions.type` (text), `field_sets.members[].type` (JSON). Content, form and spec fields store an **enum** of the kernel's types, so no contributed type can reach them.                                                                                            | **Changed:** metadata marks the field `unavailable` and read-only, and returns the stored value. A write to it is refused with `field.type_unavailable`. Other writes go ahead; before, one such field refused every profile save. |
| content filters            | `saved_searches.filters` (only `fields`, content's, can be saved)                                                                                                                                                                                                                     | the run answers 400, as for any unknown filter (unchanged)                                                                                                                                                                         |
| sale panels                | `content_types.config.sale.values` (JSON)                                                                                                                                                                                                                                             | resolved values skip it, and a save merges it back (unchanged)                                                                                                                                                                     |
| reminder scanners          | `notification_reminders.trigger`                                                                                                                                                                                                                                                      | **Changed:** skipped without a warning, and the occurrence says its module is not enabled. A trigger no unit defines still warns.                                                                                                  |
| sitemap contributors       | nowhere                                                                                                                                                                                                                                                                               | —                                                                                                                                                                                                                                  |
| order and claim effects    | the four key lists of `order_transitions` and `claim_transitions`                                                                                                                                                                                                                     | **New:** checked at boot, below                                                                                                                                                                                                    |
| preferences (T72.1's slot) | `users.preferences` (JSON)                                                                                                                                                                                                                                                            | **Fixed:** an answer to a disabled module's preference is kept through any other edit. Since T72.1 the prune had dropped it.                                                                                                       |

**AC4 found its premise stale.** The breakdown says an unknown stored effect key "fails boot (as
today)", and M29's DoD asked for the same, but nothing checked stored rows at boot. Today such a key
fails the first order that takes the transition, with a 500. There is now a module lifecycle hook,
`verify(composition)`, and commerce's implementation is `assertStoredWorkflowKeys`:

- every order and claim transition's guards, pre-effects, effects and post-effects must name an
  effect of the right kind that is composed here;
- a `post.notify:<event>` must name an event that is sent here.

A refusal names each transition and key, and points at the admin route that fixes it.

- **Worker:** `startWorker` runs it before any job.
- **Server:** the entry (`server.ts`) asks `buildApp` for it (`verifyStoredData: true`), so a refusal
  fails `listen`.
- **Test apps:** they do not run it. One file's leftover rows are not the next file's boot: four
  test files deliberately store unknown keys, and a file builds its app before its first reset.

**Kept, and said.** `syncReferenceData` now reports, for each module the selection leaves off, what
the database keeps for it: event rows, reminders, people's preference answers, profile fields of its
types, and transitions naming its effects. `data:install`, `data:upgrade` and `data:sync` print a line
per module. The sync also runs inside the selection's composition (`runInComposition`, its own
scope, not a request context). The notification catalogue therefore mirrors every core event and any
event a module outside the core contributes, and such an event gets its rows, routes and templates,
which `notify()` needs.

**Decisions:**

- **The notification reference data stays the kernel's, over every event.** Splitting it by owner
  would put two definitions on one table and move M71's pins. As it stands, a disabled module's rows
  are kept and kept current, which is what the rule asks.
- **Profile fields are the only surface a contributed field type can reach.** The rule is written in
  `docs/modules.md`; opening content fields would take their enum column to text, a schema change
  nobody needs yet.

| AC                                                                     | Test                                                                                                                                                                                                        |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 every module: exactly today's entries; the same catalogue synced     | `domain-slots.test.ts` "the manifests contribute exactly the entries the core has" (×8); "mirrors the same event catalogue… whichever modules are synced"                                                   |
| 2 commerce off: no commerce event shown; stored preferences untouched  | "lists no commerce event to operators…"; "keeps a person's answer to a commerce preference…"; "skips a stored commerce reminder quietly…"; "says, on every sync, what it keeps…"                            |
| 3 a module's field type, module off: value kept, marked, write refused | "keeps the stored value, marks the field, and refuses only a write to it" (profile, the one text-typed surface)                                                                                             |
| 4 a stored unknown effect key fails boot where commerce runs           | "refuses to serve when a stored transition names an effect nobody registered", "refuses a notified event…", "names an effect listed under the wrong kind"; `worker-start.test.ts` "refuses to start a job…" |
| 5 🔔 a module's event: `notify()` sends it, templates, preferences     | "is a key notify() accepts only where its module runs"; "is sent with the template the sync seeded, and silenced by its own preference"                                                                     |

**Found while sweeping, and fixed here:**

- **The field metadata gained `unavailable` as an always-present boolean**, rather than a key that
  appears only when true. Every other key in that document is always present, and
  `field-metadata.test.ts` holds it to one shape across every surface and type.
- **An effect a test defines at runtime resolved nowhere once an app had composed its modules**,
  because no module contributes it. `defineOrderEffectForTest` registers one that every composition
  resolves, like the other registries' `addForTests`. The two workflow test files use it.

**Verified:** `domain-slots.test.ts` 21 cases, `worker-start.test.ts` 9 (one new). A sweep of every
test touching the eight surfaces (events, fields, profiles, filters, sale panels, reminders, the
sitemap, orders, claims, workflows, reference data, modules, preferences, invoices, memberships,
the inbox, digests, push, the catalogue, saved searches, install, recipes, the worker), plus
`test/unit`, the meta suites, `test/contract` and `src`: 599 files, 7 315 tests. The four failures
are the two findings above and a stale `openapi.json`. The 26 files around them were re-run
afterwards: **282 passed**. Lint, all three typechecks, and the generator checks are clean.

**Sabotage, each on the committed code, restored with `git checkout --` and its hash checked (ten, ten caught):**

- **The preference prune drops a disabled module's answer again** (T72.1's regression): "keeps a
  person's answer to a commerce preference" fails.
- **The catalogue lists every row**, or **answers a disabled module's event by key**: "lists no
  commerce event to operators" fails, each time.
- **The boot check skips an unknown effect:** AC4 fails, in the app and in `worker-start.test.ts`.
- **The boot check skips the notified event:** "refuses a notified event this instance does not
  send" fails.
- **A profile save refuses an untouched unavailable field**, or **the metadata stops marking one
  read-only:** AC3 fails, each time.
- **The composition stops looking up a preference's silenced event:** its refusal case fails.
- **The scheduler treats a disabled module's scanner as unknown:** "skips a stored commerce reminder
  quietly" fails. It warns, and the reason reads as a mistake.
- **The sync mirrors only the core's events:** AC5's send fails, because a module's event has no
  template row.

## T72.4 — Provider registries by manifest, not by side-effect import (#1192)

Payment gateways, the carrier, the shipping and coupon rule types, and the translation, generation and
vision vendors used to exist because a file imported the file that registered them. The payment
webhook found its gateway only because its controller imported the provider barrel first. Each is now
listed in the manifest that owns it (`src/modules/<id>/providers.ts`), the registry holds what is
composed, and no `register*` function is exported. **There is no side-effect import left in `src`**,
and a test fails on the first one added.

**The count was 31, not 29.** T72.3 had left the order and claim effects and the reminder scanners
registering by import (five `import "./effects.js"` lines and the reminders barrel's
`import "./scanners.js"`). They follow the same rule now: `define*` only validates, each file exports
its list, and the registry reads it.

**Seven slots, and who owns them:**

| Slot                                                             | Owner    | Entries                         |
| ---------------------------------------------------------------- | -------- | ------------------------------- |
| `paymentProviders`                                               | commerce | `offline`, `stripe`, `zarinpal` |
| `shippingProviders`                                              | commerce | `manual`                        |
| `shippingRules`                                                  | commerce | 9 gates and 11 rates            |
| `couponRules`                                                    | commerce | 15 gates and 7 effects          |
| `translationProviders`, `generationProviders`, `visionProviders` | kernel   | `echo`, `http_json` each        |

The kernel owns the automation vendors because it owns machine translation: the worker, the settings
and the provider rows are the kernel's, and the assistant (content's) reaches its vendor through them.

**Decisions:**

- **Flat slots, not `contributes.providers.{…}`** as the breakdown sketched. Every slot the
  composition knows is a keyed list that is validated, catalogued and generated per slot. A nested
  object would be the one slot of a different shape, and its duplicate check, its catalogue row and
  its page would each need code of their own.
- **The registries read their lists on first use** (`CoreEntries`, a function where a list was). A
  gateway imports the services that look gateways up: `zarinpal.provider` imports
  `payment-method.service`, which asks the registry. Built at load, that cycle meets a gateway before
  its module has defined it, whichever file is imported first. Every other registry still builds at
  load, so a malformed entry fails the import that defines it, as before.
- **The test seams are overlays, not held to the port.** `addTest*`/`removeTest*` replace
  `register*`/`unregister*` in 30 test files. A test fake is put in front of every composition, a same
  key in the shipped one's place. Removing it brings the shipped one back, where `unregister*` used to
  delete it. It skips the port check so a test can still put a deliberately broken gateway in front of
  the runtime checks written for one (`cannotStore`, `noMandates`).
- **The notification channel providers are not a slot.** Each answers a member of the `ChannelType`
  enum, so a module could add one only with a migration of the core's schema. They register in their
  own file, not by import, and `assertEveryChannelTypeHasAProvider` already holds them at boot.

**AC6: the port, at boot.** `definePaymentProvider`, `defineShippingProvider`, `defineShippingRule`,
`defineCouponRule` and the three automation `define*` are what the composition runs over each
contributed entry. For a gateway, that means:

- `startPayment` and `refund` are implemented;
- every optional method is a function when present. That includes `supportsCurrency`, the method
  M62b found declared since M29 and called by nothing;
- the flags are booleans;
- a declared capability is backed by its methods. `supportsMandates` needs authorise, charge and
  revoke; `supportsReturn` needs `completeReturn`.

`mandate.service.ts` said such a gateway "is a boot-time mistake", and until now nothing checked it
at boot.

**Found and fixed here:**

- `test/endpoint/_meta/redemption-caps.test.ts` finds each coupon gate by splitting `gates.ts` on the
  registration call. It splits on `couponRule(` now. Its non-vacuity floor is what would have caught
  a rename that left it reading nothing.
- `SHIPPING_GATE_TYPES` and `SHIPPING_RATE_TYPES` existed "so tree-shakers never drop the
  registrations". The exported lists are the reference now, and the one test reading the rate order
  reads the list itself.
- `resetOrderEffectsForTest` and `resetClaimEffectsForTest` had no caller, so they are removed.
- `docs/modules.md` listed adding a nav item, a search provider, a widget or a bulk action as not
  possible yet. T72.2 made it possible, and the row is removed.

**No API change.** `openapi.json`, the bundles and the collection regenerate unchanged. With every
module enabled each registry holds exactly what it held (AC2), and with commerce off its routes are
gone with its gateways.

| AC                                                   | Test (`test/contract/provider-slots.test.ts`)                                                                                                                                                                                 |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 no side-effect import in `src`, pinned             | "has no side-effect import of a relative module anywhere in src" (walks 1 000+ files; the pattern is checked both ways)                                                                                                       |
| 2 every module: today's providers; suites unchanged  | "holds today's entries, composed or not" (×7); "is contributed by its owner, and by nobody else" (×7); "holds none of commerce's where commerce is off"; and the payment, shipping, coupon and automation suites in the sweep |
| 3 the webhook resolves zarinpal from the composition | "finds zarinpal, which commerce lists, with no import of the provider barrel"; "finds a gateway a module contributes, only where that module runs"                                                                            |
| 4 a second `stripe` stops the boot naming both       | "refuses a module contributing a gateway keyed stripe, naming both"                                                                                                                                                           |
| 5 `register*` not exported, at the type level        | "exports no register function from any provider registry" (runtime, and seven `@ts-expect-error`s that `typecheck:test` fails when one returns)                                                                               |
| 6 🔒 a contributed gateway implements the whole port | "refuses a supportsCurrency that is not a function", "refuses mandates declared and not implemented", "refuses returns declared…", "refuses a gateway missing a method…", "holds every other provider slot to its port too"   |

**Verified:** `provider-slots.test.ts` 26 cases. A sweep of every test touching payments, shipping,
coupons, automation, the assistant, translation, memberships, orders, claims, refunds, reminders,
workflows, checkout, carts, invoices, wallets, webhooks and notifications, plus `test/unit`, the meta
suites, `test/contract` and `src`: 618 files, 7 618 tests, **7 616 passed**. The two failures were one
line-number pin in `stored-authz-strings.test.ts`, which moved with the removed import; its companion
case exists to catch exactly that. Lint, all three typechecks, and the six generator checks are clean.

**Sabotage, each on the committed code, restored with `git checkout --` and its hash checked (six, six caught):**

- **A side-effect import re-added** to `payment-method.service.ts` (the DoD's case): AC1 fails and
  names the file.
- **The port check stops looking at mandates:** "refuses mandates declared and not implemented" fails.
- **`registerPaymentProvider` exported again:** AC5 fails at runtime, and `typecheck:test` fails on
  the unused `@ts-expect-error`.
- **Commerce's manifest drops zarinpal:** AC2 fails twice, and AC3's zarinpal webhook answers 404.
- **The gateway lookup ignores the composition:** "finds a gateway a module contributes" fails.
- **`redemption-caps.test.ts` splits on the old token:** its two rules and its non-vacuity floor fail.
  The rename could not have left it reading nothing.

## T72.5 — Capabilities: kernel plus module-declared, grants as reference data (#1193)

A unit declares the capabilities its guards check, and the system roles that hold each by default.
The system roles' grants are reference data, so a capability a module brings reaches them on the
next sync with no migration. A guard nobody could pass stops the boot, naming the route. A module
that is off keeps its grants and offers none of them.

**The slot, and who owns what.** Each unit lists its capabilities with `capabilitiesNamed([...])` in
its `domain.ts`. The declarations read `grantedTo` from `system-roles.ts`, which stays the one place
a reader learns who holds what. A module outside the core declares
`defineCapability({ key, grantedTo })`.

| Owner          | Capabilities                                                                                                                                                                                                                                                                                       |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| kernel (26)    | the `content:*` family (manage, read, author, report), `forms:manage`, `specs:manage`, media (3), `translation_review:manage`, users (2), organisations, memberships, settings, notifications (2), impersonation (2), features, audit, personal data, supervision, history, and the developer tier |
| content (2)    | `menus:manage`, `taxonomy:manage`                                                                                                                                                                                                                                                                  |
| engagement (5) | submissions, newsletter, cases (manage and author), UGC                                                                                                                                                                                                                                            |
| commerce (24)  | orders and the desk (10), tax confirmation, wallet adjustment, coupons (3), shipping, inventory and costing (4), stocktake (2), claims, subscriptions (2)                                                                                                                                          |

**Ownership was measured, not guessed.** Every route was recorded with its owner and its declared
permission, and each capability's expansion was run against them. A capability belongs to the unit
that must be enabled wherever a guard naming it runs. That is why the kernel owns content's family,
`forms:manage` and `specs:manage`: 31 kernel routes guard on `content.*` (field metadata, field sets,
content translation), and two each on `forms.*` and `specs.*`. **Filed: IDEA-72.4 (#1288)** moves
those routes to content and engagement, and the capabilities with them.

**The rules a declaration is held to** (`defineCapability`):

- `<resource>:<verb>`;
- `grantedTo` names only system roles;
- anything granted to a system role is granted to `developer` too, because nobody may be given what
  the install tier cannot hand out;
- a developer-only capability is granted to the developer alone;
- one owner per key, and a second stops the boot naming both.

**The type.** `Capability` stays the core's literal union, so a typo in a first-party guard is still
a compile error, and a test holds that with `@ts-expect-error`. A module's capability is a branded
`ModuleCapability`, and `AnyCapability` is either. The breakdown sketched a generated `.d.ts` union.
The tuple already gives TypeScript the union, so no generator was needed.

**Three questions, answered separately** (`capability-registry.ts`):

- **Composed here:** what this instance has. It is what a role may be granted, what the catalogue
  lists, and what a guard may name.
- **Known:** what a stored grant resolves to. That is the core's capabilities whether or not their
  module runs here, plus any composed here. A user's resolved set is cached across processes, so it
  must not depend on the composition.
- **Kept:** the core's capabilities that are not composed here, which means a disabled module's.

**What changed where:**

- **The system-role sync:** each role's grants are its spec's plus every grant the composed modules'
  capabilities make to it. With every module enabled that is exactly the spec (AC1). The spec names
  the core's capabilities whatever runs, so a disabled module's grants stay (AC4) and the sync
  reports no change for them. A custom role is never read or written (AC6).
- **The role editor:** a write accepts what is composed here (`422 role.unknown_capability`
  otherwise). A replace keeps a disabled module's grants. Reads do not list them, and the audit's
  before and after name the same list. New endpoint: `GET /admin/roles/capabilities`, the catalogue,
  with each capability's owner.
- **The boot (AC3):** the auth plugin's `onReady` already refused a route permission missing from
  the catalog. It now also requires every route permission to be reachable from a capability
  composed here, and every `requireCapability` to name one. The error names the route and the key.
  `requireCapability` gained the `endpoint` argument `requirePermission` has.
- **Expansion:** a module's capability expands to nothing and is checked by name. `expandAlias` is
  reached only for the core's, so a module's grant can no longer throw in the permission expansion.
- **Migrations (AC5):** `migration-conventions.test.ts` refuses a new migration that inserts into
  `role_capabilities`. The fifteen that did are frozen by name, checked both ways, until the M73
  squash.
- **Kept, and said:** the sync's report per disabled module gains "role grants of its capabilities".

**Stated limit:** the request schemas keep their enum of the core's capabilities. So an outside
module's capability can be held (sync) and checked (`requireCapability`) but not granted to a custom
role through the API. Outside modules become real in M77; the enum becomes the instance's then.

| AC                                                                               | Test (`test/contract/capability-slots.test.ts` unless named)                                                                                                                                                                                                              |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 every module: the tuple's members; system roles' synced grants = their specs   | "composes exactly the tuple, each capability declared by one unit"; "gives every capability… to the roles the specs name"; "syncs every system role's grants to exactly its spec"                                                                                         |
| 2 a module's capability reaches super_admin with no migration                    | "is granted to the roles it names…"; "is held by a super-admin, and passes the guard that checks it" (a probe route, 200 and 403); "is in the role editor's catalogue, owned by its module"                                                                               |
| 3 a guard naming what no enabled owner declares fails boot, naming route and key | "names the route and the capability no unit here declares"; "names the route and a permission only a disabled module's capability grants" (and boots with commerce); "keeps a typo in a core guard a compile error"                                                       |
| 4 commerce off: not in the catalogue; stored grants stay                         | "lists none of commerce's in the role editor's catalogue"; "keeps a role's commerce grant through an edit, and does not show it"; "refuses to grant one of commerce's while commerce is off"; "leaves the system roles' commerce grants where they are, and reports them" |
| 5 a new grant migration fails the convention                                     | `migration-conventions.test.ts` "inserts no capability grant: a grant is reference data"                                                                                                                                                                                  |
| 6 🔒 the sync never touches a custom role                                        | "keeps exactly its grants through every sync, whatever the modules"                                                                                                                                                                                                       |

**Verified: the whole suite, because this reaches every admin request's capability set.** 1 207 files,
16 154 tests: **16 137 passed**, 11 skipped. The 6 failures were T72.3's field-metadata signature,
which that task's re-run had missed in the endpoint suite; `74d69e36` fixes the pin. Along the way,
three pins moved with the new route (`ROUTES_BY_PREFIX` `/admin` 32 → 33, `ROUTES_BY_MODULE` kernel
304 → 305), the catalogue joined the pagination rule's exemptions with its reason, and its handler
lives in the permissions controller rather than inline, so neither inline-handler ratchet moved.
`capability-slots.test.ts` has 16 cases. Lint, all three typechecks, and the six generator checks are
clean.

**Sabotage, each on the committed code, restored with `git checkout --` and its hash checked (seven, seven caught):**

- **A role replace drops a disabled module's grant** (the T72.1 preference-prune shape, again):
  "keeps a role's commerce grant through an edit" fails.
- **The boot's reachability check is off:** both AC3 cases fail. The ghost capability and the orders
  permission each boot.
- **The sync grants the spec alone:** AC2's first two fail. The module's capability reaches nobody.
- **The editor accepts any core capability, composed or not:** "refuses to grant one of commerce's
  while commerce is off" fails.
- **The role view lists a disabled module's grant:** the same AC4 case fails on the response.
- **`defineCapability` allows a grant past the developer:** the declaration rules case fails.
- **A grant migration dropped from the frozen list:** "inserts no capability grant" fails and names it.

## T72.6 — i18n: locales and catalogues from the kernel, the modules and configuration (#1194)

A new language is catalogue files plus configuration, with no code. The locales an instance knows,
and the messages in each, are two more slots: the kernel brings `en` and `fa` and its own words,
each module brings its words, and an operator's `QUARKINO_LOCALES_DIR` brings languages of its own.
A disabled module's words are not loaded.

**The two slots.** `locales` holds `LocaleMeta` (`defineLocale`: a lower-case code, an English
name, an endonym, and `ltr` or `rtl`). `messages` holds `MessageCatalogue`, one unit's messages in
one locale (`defineCatalogue`), keyed `<unit>/<locale>`. Both are composed like every other slot, so
the rules are the protocol's: a key has one owner, and a refusal names the unit, the slot and the key.
Three rules are the slots' own:

- a catalogue is in a locale some unit composed here brings;
- the baseline, `en`, is always composed;
- **a namespace has one owner.** The namespace is the part of a key before its first dot. A module's
  keys can never pass for the kernel's, and a key cannot move between owners unnoticed. The check
  runs at load over the first-party catalogues, and at every composition.

`isKnownLocale`, `localeMeta`, `localeDirection`, `knownLocaleCodes` and `resolveMessage` answer
from the composition. Where nothing is composed, they answer with every first-party entry, as
before. `KNOWN_LOCALES` and `KNOWN_LOCALE_CODES`, the literal registry that tests used to write a
line into, are gone. The test seam is `addLocaleForTests`.

**The split, by owner.** Each domain file went to the unit whose routes serve its domain. Four files
held namespaces of two owners, which the milestone-per-file convention allowed ("the file is the
milestone's, the keys are the domain's"). They were split by namespace, mechanically, comments
travelling with the entries they precede.

| Unit           | Catalogue files                                                                                                                                                                                                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| kernel (35)    | stays in `src/i18n/messages/<locale>/`. Split out of mixed files: `ip-block.ts` and `outbound.ts` (from `links.ts`, raised by `ip-block.service.ts` and `safe-fetch.ts`), and `money.ts` keeps only `money.*`, which `src/lib/money/money.ts` raises                                  |
| content (9)    | `src/modules/content/messages/`: content, taxonomy, spec, menu, layout, collections, config (the content-type config), links (links, redirects, short links, SEO, link checks), and `automation.ts` (the `entry.*` and `assist.*` keys of the kernel's automation and glossary files) |
| engagement (3) | `src/modules/engagement/messages/`: case, form, ugc                                                                                                                                                                                                                                   |
| commerce (17)  | `src/modules/commerce/messages/`: cart, checkout, coupon, downloads, inventory, invoicing, membership, the five order files, payment-gateway, sale-rules, shipping, wallet, and `pricing.ts` (currency, tax, price, customer group, price list, campaign, from `money.ts`)            |

**AC1, measured.** The merged `en` and `fa` catalogues were written out, sorted, before the move and
after it. Both hash to `0365b922…`: every key is present and every message is byte-identical. The
parity test now runs per unit, so a key that moved units in one locale and not the other is named
with its unit.

**The operator's directory.** `QUARKINO_LOCALES_DIR` names one folder per locale, named by its
code, holding `locale.json` and one `<unit>.json` per unit it translates
(`src/i18n/locales-directory.ts`). It is composed as one more unit, `QUARKINO_LOCALES_DIR`, into the
same two slots. The API (`buildApp({ localesDir })`), the worker (`startWorker({ localesDir })`),
which renders notifications, and the reference sync all compose it. It is held to the same rules as
the rest:

- `locale.json` for a language the kernel already brings is refused as twice-contributed;
- a catalogue in a language nobody declares is refused;
- a key in another unit's namespace is refused;
- a folder that is not a locale code, a direction that is not `ltr` or `rtl`, a `locale.json` whose
  `code` is not its folder's, a file for a unit the core does not have, invalid JSON, a stray file:
  each stops the boot, naming the file. Every problem is listed at once, so one fix run is enough;
- a catalogue for a module this instance does not run is skipped and not loaded.

A message a catalogue leaves out resolves through the existing chain, in `en`, never as its key. The
boot logs a warning with each unit and locale that has gaps. **New: `npm run locales:check -- <dir>`**
(`scripts/i18n/check-locales.ts`) composes the directory with the selected modules as the boot does,
then exits non-zero listing each gap by unit, locale and key, so a deploy can refuse an incomplete
translation. M74's `quarkino` CLI can adopt it as it is.

**Found and fixed in passing:**

- **The default-locale settings could never name an operator's language.** `i18n_default_locale`
  and `default_locale` are SELECTs, the settings API refuses a value outside the options, and the
  options were a literal `[en, fa]`. They are now every known locale where the settings are synced,
  so the sync converges them.
- **Three meta rules read the catalogues by path**, `src/i18n/messages/`: message-key reachability
  (#968), parameter binding (#974) and collision answers. Left as they were, they would have lost
  every module key from their population, and the reachability rule would have counted each module
  catalogue as code that names its own keys, a guard green for the wrong reason. They now share one
  predicate, `isCatalogueFile`. **My first version of it matched nothing**, because the source walk
  yields repo-relative paths; the three rules' non-vacuity floors failed it at once.
- **§14.1 of the product overview named the enabling setting `i18n_enabled_locales`.** It is
  `i18n_active_locales`.

**AC4, the kernel's side.** The kernel's catalogue shares no namespace with a module's, which the
namespace rule enforces. "No kernel message references a commerce key" is asserted over the kernel's
own code: its manifest files, the route plugins and definitions they import, and what those import
directly. Nine module keys are named there, and each is on record, with where it comes from:

- `currency.*` (2): a kernel report reaches `currency.service.ts`;
- `customer_group.*` (4) and `price_list.*` (2): the kernel's user bulk actions reach
  `customer-group-admin.service.ts`;
- `entry.not_found`: the kernel's content-translation worker (#1288).

With commerce off, the kernel asks for one of those and is answered in the throw's own English.
Inverting the edges is M76 T76.2's work; the list is its ratchet, and it is checked both ways.

**Stated limits:**

- **Install inputs do not see the directory yet.** The install's `site.defaultLocale` and a recipe's
  `locale` input are validated before anything is composed, so they know the first-party locales
  only. `quarkino install` (M74 T74.6) composes first; recorded on that issue.
- **A directory adds; it does not override.** An `en/commerce.json` in it collides with commerce's
  own catalogue and is refused. Overriding a shipped message is IDEA-27.10's runtime layer.
- **Read once, at boot,** like `QUARKINO_MODULES`: a changed directory needs a restart.

| AC                                                                       | Test                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 every message resolves as today; parity and `en-XA` green              | `i18n-slots.test.ts` "every message resolves inside the composition exactly as outside it", "each unit's fa catalogue is its en catalogue's keys"; `message-catalog.test.ts` parity per unit and `en-XA`; the before/after hash                                                           |
| 2 `de` from a directory, `?locale=de` answers German, nothing under src/ | `i18n-locales-directory.test.ts`: seven requests, one or more per unit, in German with `Content-Language: de`; `Accept-Language: de-DE` reaches a field message; "nothing under src/ carries a word of the German"; the default-locale setting offers `de`                                |
| 3 one missing commerce key: parity names it, runtime falls back          | "npm run locales:check fails naming commerce, de and cart.empty"; "and the running app answers the missing one in English"; a key the baseline does not have is named too                                                                                                                 |
| 4 commerce off: its keys not loaded; kernel names none                   | `i18n-slots.test.ts` "its catalogues are not composed, so none of its keys is present, in any locale", "the kernel's catalogue uses no namespace a module's does", "the kernel's own code names no module's key beyond the ones on record"; the directory's `de/commerce.json` is skipped |
| 5 an invalid directory entry fails boot, naming it                       | the AC5 block: a bad folder name, a bad direction, a code that is not its folder's, a missing name, an unknown unit, invalid JSON, a stray file, all at once, a language nobody declares, `fa/locale.json`, a borrowed namespace, a missing directory, and `buildApp` rejecting           |

**Verified: the whole suite, because every message resolves through this.** 1 209 files, 16 165
tests: 16 129 passed, 11 skipped, 25 failed, and one unhandled rejection. None of the 25 was the
change:

- **17 were `ENOENT` on the two deleted `links.ts`.** The census rules list files with
  `git ls-files`, and those were deleted without `git rm`. Staged, they pass (the T72.3 lesson,
  again).
- **`gate-definition.test.ts`:** `locales:check` has the shape of a gate step (`*:check`). It is an
  operator's tool, and the repository has no directory to give it, so the shape rule is narrowed in
  the open, in `OPERATOR_CHECKS`, with the reason.
- **`gen-modules.test.ts`:** `docs/modules.md` went past its 250 lines. The operator's procedure
  moved to a page of its own, **`docs/locales.md`** (new), and the modules page keeps six lines on a
  module's words.
- **`source-layers.test.ts`:** a module's `messages/` is a folder of the module's own, like
  `recipes/`, so it joins `MODULE_FOLDERS`. Nothing a layer guard reads may live there, so
  `i18n-slots.test.ts` holds each file in it to data: a domain file imports nothing and exports one
  object, and an index imports only its own locale files and the two catalogue helpers.
- **The unhandled rejection** was `install-instance.test.ts`, a latent defect from T71.10 that this
  run's timing surfaced. Its refusal test started `install()` and `upgradeInstance()` together in an
  array literal and awaited them one by one. When the second rejected first, nothing was awaiting
  it. Fixed in its own commit.

**Sabotage, each on the committed code, restored with `git checkout --` and its hash checked (nine,
nine caught):**

- **A catalogue in a locale nobody brings is accepted:** the contract case and the directory's
  "a language nobody declares" case fail.
- **The namespace rule is off:** "a namespace two units use" and the directory's borrowed-namespace
  case fail.
- **The directory loads a disabled module's catalogue:** the AC4 directory case fails.
- **`resolveMessage` reads every first-party catalogue, not the composition's:** ten cases fail,
  AC4's "not composed" and every German answer among them.
- **The directory is ignored:** 22 of the 23 directory cases fail.
- **The default-locale options go back to the literal:** the options case fails.
- **The catalogue predicate loses the modules' trees:** the reachability and collision rules fail on
  their population floors. **The parameter rule did not:** its floor was a count the kernel's
  catalogue clears alone. It now has to derive one known placeholder message per module
  (`ab014111`), and the same sabotage fails it.
- **A kernel service names `order.not_found`:** the kernel-surface case fails, naming the key and the
  file.
- **The baseline check is off:** "a composition without the baseline locale" fails.

Lint then found one of mine: `isLocaleCode` was a type guard, so a folder name it refused narrowed
to `never` inside the error message. It returns a boolean now. The format check found two files
T72.2 committed unformatted (`src/services/export/registry.ts`,
`src/services/reports/definitions/catalog.reports.ts`), formatted in their own commit. The two new
test files have 13 + 2 and 23 cases. Lint, all three typechecks, and the six generator checks are
clean.

## T72.7 — Model-keyed registries keyed by (module, model) (#1195)

A module that owns a table now classifies it where it declares it, and every registry that governs
data reads that declaration **whether or not the module is enabled**. Disabled means "not serving",
never "not governed": a module that is off still has its tables, and its rows are still somebody's
data.

**The declaration.** `ModelDeclaration` (`src/data/models/define.ts`) is one object per table:

| Field           | The registry it is read by                                      | Owed when                                   |
| --------------- | --------------------------------------------------------------- | ------------------------------------------- |
| `scope`         | `TABLE_SCOPE`, `src/services/authz/scoped-tables.ts`            | always                                      |
| `personalData`  | `PERSONAL_DATA`, `src/services/privacy/personal-data.ts`        | always                                      |
| `retention`     | `RETENTION_POLICY`, `src/services/retention/policy.ts`          | always                                      |
| `exportSection` | `SECTION_OF`, `src/services/privacy/export-sections.ts`         | exactly when it exports (`full`, `summary`) |
| `purge`         | `PURGE_JOBS`, `src/services/retention/registry.ts`              | exactly when it is purgeable by age         |
| `history`       | `TRACKED_MODELS`, `src/services/history/registry.ts`, by `type` | when its changes are recorded               |

The type requires the first three, and `defineModel` refuses the rest when they disagree with
them: an export with no section, a section with nothing exported, a window by age with no job, a job
on a retained or count-bounded table, a job or a history naming another model, an instance scope
with no reason, a name not in PascalCase. The words a classification is written in (`scoped`,
`global_`, `retained`, `purgeable`, `NO`) moved to `src/data/models/classify.ts`, which imports types
only, so a module's declarations and the kernel's registries write them the same way without
importing each other.

**The split.** 132 of the 219 models moved to the module that owns them, generated rather than
hand-copied, each entry's comments travelling with it: content 41
(`src/modules/content/models.ts`), commerce 77, engagement 14. The kernel's 87 stay in the six
files, renamed `KERNEL_*`. Each registry is now the kernel's map joined with every first-party
module's declarations (`governed`, `src/data/models/govern.ts`), which refuses at load a model
classified by two owners, naming both. A table goes to the module whose domain it is (its routes,
its reference data); the kernel keeps what every instance has.

**AC1, measured.** Every registry was written out, sorted, at HEAD and on the tree, functions
included as source text: `TABLE_SCOPE` 219, `PERSONAL_DATA` 219, `RETENTION_POLICY` 219,
`SECTION_OF` 78, `PURGE_JOBS` 25, `TRACKED_MODELS` 8, all identical, and the three jobs that declare
cascades are still ordered as before. `modelOwner(model)` answers `kernel` or the module for every
model in the schema. The purge jobs run kernel first, then the modules': the only cascades between
registered jobs are among the kernel's notification tables.

**The slot.** `models` opens, the thirtieth (`SLOT_CATALOGUE`, `docs/extension-points.md`), and the
three manifests contribute their lists. Its composition check refuses, both ways, a unit and the
registries disagreeing (`assertModelsGoverned`): a unit contributing a model the registries do not
govern (the fail-closed half: it would serve a table no scope, export or sweep sees), a model the
registries attribute to another unit, a declaration that is not the one the registries read, and a
model the registries attribute to a unit whose manifest does not contribute it.

**The leakage matrix.** Its 36 factories moved to one kit per owner, `test/helpers/leakage/`
(kernel 13, content 5, commerce 14, engagement 4), keyed as before and now given their parents as a
parameter instead of a shared `ctx`. `factoryGaps` is the rule, a pure function: a scoped model
whose owner's kit has no factory, a factory in the wrong unit's kit, and a factory for a model that
is not scoped are each named with the model and the owner. The matrix runs the same 73 cases, at the
same per-model cost. Three comments had sat above the wrong factory since they were written (the
bulk-run note above `LinkCheckRun`, the stock notes above `WarrantyRegistration`); the split exposed
them, and they now sit on `BulkTranslationRun`, `ProductUnit` and `InventoryItem`.

**The retention report and dry-run** carry `owner` on every row (response schemas and `required`
updated). An operator reading "commerce is off, why is the sweep deleting webhook receipts?" is
answered on the row.

**The fixture module.** `sample` declares one scoped table, `SampleProbe`
(`test/fixtures/modules/sample/models.ts`), and a kit for it (`leakage.ts`). The schema is one file
until M73, so it has no table: what the fixture proves is the rule, against the schema's model list
with `SampleProbe` added.

**Deviations from the breakdown, each for a reason:**

- **The leakage factories are not `contributes.testing.rowFactories`.** A manifest is production
  code, and a factory imports the test database helper: a manifest carrying them would put test code
  in the build. They are colocated with each unit's test helpers instead, and `factoryGaps` asks for
  them by owner, which is the check the breakdown wanted.
- **The registries read `src/data/models/first-party.ts`, not the composition.** That is AC2's own
  rule made structural: a registry built from the enabled units would pass by construction for the
  module that is off. The manifests contribute the same lists, and the composition check holds the
  two to each other.
- **AC5 runs on commerce, not on the fixture.** The fixture has no table to hold a row. The export,
  sweep and dry-run cases run with commerce off, on its real tables (`model-governance.test.ts`).

| AC                                                               | Test                                                                                                                                                                                                                                           |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 every model classified once in each registry, owner recorded   | `model-slots.test.ts` "classifies every model in the schema exactly once" (three registries), "records an owner for every model", "reads each registry's module entries from the declarations themselves"; the before/after dump               |
| 2 a disabled module's models are still guarded                   | `model-slots.test.ts` "classifies, exports, sweeps and tracks commerce's tables with commerce off", "puts commerce's scoped tables in the leakage matrix with commerce off"; `model-governance.test.ts` with commerce off                      |
| 3 the fixture's scope removed: the guard names model and owner   | "names the model and its owner when the scope is removed" (the static guard and the boot); "names a model in the schema that nobody declares", "a declaration whose model the schema does not have", "both owners of a model classified twice" |
| 4 the fixture's model with no factory: the matrix names it       | "names the model and its owner without it", "a factory in the wrong unit's kit, and one for a model that is not scoped"; the matrix's own first case runs the same rule                                                                        |
| 5 an export for a user with module rows has the module's section | `model-governance.test.ts` "still gives a person their orders in their export"                                                                                                                                                                 |
| 6 the sweep applies a module model's policy; the dry-run's owner | "still sweeps a commerce table on its own clock", "reports a module's table under its owner in the dry-run and the report"                                                                                                                     |

**Stated limits:**

- **Only first-party modules' tables are governed.** A module outside the repository cannot declare
  a model the registries read: the composition refuses it. That is M77's packaging, and it will add
  the project's list beside `first-party.ts`.
- **Three of the nine checklist files are code, not classification**, and stay where they are: the
  export section's builder (`export-bundle.ts`, `export-records.ts`), its furnishing row
  (`export-bundle-furnishing.ts`), and an unscoped read's reason (`organization-scope-reads.test.ts`).
  Each is still asked for by a guard that names the model. The builders reading module tables from
  the kernel are kernel → module edges, M76 T76.2's (#1238, with the rule that a moved builder must
  still run for a disabled module).

**Verified: the whole suite, because every registry that governs data changed shape.** 1 211 files,
16 235 tests: 16 219 passed, 11 skipped, 5 failed. None was a behaviour change, and each is fixed:

- **`openapi.json` was stale**: the two retention responses gained `owner`. Regenerated; the spec
  diff is those eight lines, additive.
- **The retention report's row-shape pin** lists `owner` now; the dry-run's endpoint test asserts it
  on its own row.
- **`stored-authz-strings.test.ts`'s exemption is keyed by line**, deliberately, and the line moved
  (`history/registry.ts` 295 → 186). The rule walks all of `src`, so the history gates that moved
  into `models.ts` are still in its population.
- **`loop-assertions.test.ts` caught one of mine from T72.6**: the parameter rule's module floor
  (`ab014111`) asserted inside a loop. It collects and asserts once now (`1eb19eee`).

The failing files and every file the fixes touched were re-run green (9 files, 91 tests). The two new
test files have 33 and 4 cases. Lint, all three typechecks and the five generator checks are clean.

**Sabotage, each on the committed code, restored with `git checkout --` and its hash checked (nine,
nine caught):**

- **The fixture's `scope` removed** (AC3): "closes every gap once it is declared" fails with
  `"SampleProbe", owned by "sample", is not classified in scoped-tables.`
- **The fixture's kit emptied** (AC4): "passes with the sample's kit" fails with
  `SampleProbe (sample) is organisation-scoped and the matrix cannot build one`.
- **Commerce's `Order` factory renamed** (AC4, first party): the matrix's first case fails naming
  `Order (commerce)`, and the renamed factory as not scoped.
- **The sweep skips a module that is not composed** (AC2, AC6): "still sweeps a commerce table on its
  own clock" fails.
- **The export drops a disabled module's orders** (AC2, AC5): "still gives a person their orders in
  their export" fails.
- **Every row's owner answered as the kernel** (AC6): the dry-run and report case fails.
- **The `models` slot's check off**: "refuses to compose a unit whose model no registry governs"
  fails.
- **The union lets a second owner through**: "names both owners of a model classified twice" fails.
- **`defineModel` accepts an export with no section**: its refusal case fails.

## T72.8 — Pinned counts become kernel counts plus membership (#1196)

A registry a module contributes to is asserted by its members, never by its size. A count broke
whenever a module added an entry, and passed when one entry was swapped for another.

**`expectRegistry(entries, { slot, kernel, modules? })`** (`test/helpers/registry-expect.ts`) holds a
registry to two things: the kernel's keys, exactly, and every module's contributions, by key, read
from the manifests (every first-party module by default). The slot's own `keyOf` names an entry, and
a registry that lists its keys is read as those keys. Every disagreement is reported at once:

- a key in the registry that neither the kernel's list nor a module contributes;
- a kernel key missing from the registry;
- a module's entry missing, with its owner;
- a duplicate;
- a kernel list that claims a module's key.

**The census.** The breakdown's "74 `toHaveLength` pins over registries" came from the research
report, which counted every `toHaveLength(N)` and `.length).toBe(N)` line in `test/unit` and beyond.
Most are page sizes, hashes and fixture rows. T72.2 to T72.6 had already turned the back office's,
the domain's, the providers' and the capabilities' pins into membership as they opened each slot. A
parse of every test file (1 543 count assertions) against every registry's exports left **three**,
and the new guard found the same three:

| Pin                                                  | Was                 | Is                                                                      |
| ---------------------------------------------------- | ------------------- | ----------------------------------------------------------------------- |
| `src/services/notifications/events/registry.test.ts` | `toHaveLength(120)` | `expectRegistry`, the kernel's 54 events by key, the modules' 66        |
| `test/unit/field-registry.test.ts`                   | `toHaveLength(19)`  | `expectRegistry`, the kernel's 19 types by key                          |
| `test/endpoint/_meta/coupon-rule-configs.test.ts`    | `.length).toBe(22)` | `expectRegistry`, no kernel rule types, commerce's 22 from its manifest |

The field surfaces' four sizes (16, 10, 7, 9) and their union's (19) are a kernel constant, not a
composed slot, and are now their members too: a type swapped for another is a widening as well.
`queue-names.test.ts`'s 23 already lists every name exactly, and `QueueName` is the kernel's.
`rate-limit-policy.test.ts`'s 22 metered endpoints is a list keyed by route and held both ways
against the routes; its size is a deliberate review tripwire, not a registry.

**AC3, the guard.** `test/endpoint/_meta/registry-pins.test.ts` refuses `toHaveLength(N)`, and
`toBe(N)` / `toEqual(N)` on a `.length`, a `.size` or an `Object.keys(…)`, with N of 2 or more, on
anything a test imports from a registry file. Registry files are derived, not listed: every file in
`src` that reads a slot (`composedMap`, `composedDerived`, `composedEntries`) or builds a data union
(`governed`), the list each one is built from, and everything under `src/modules/` and
`src/data/models/`. It follows a pin through one local variable and across lines (TypeScript
compiler, as `loop-assertions.test.ts` does), reads `test/**` and the colocated `src/**/*.test.ts`,
and is held to positive controls (five shapes, one through a local, one through a dynamic import)
and negative ones: 0 and 1 are statements about members, floors prove a population is not empty, a
comment and a string are not code, and a registry the test built from its own list
(`buildModuleRegistry(units)`) holds the test's input.

**My first version was fooled by a string.** `expect("allReports").toHaveLength(10)` counted,
because identifiers were matched in the subject's text; the negative control failed it, and they
are read from the syntax tree now.

| AC                                                                   | Test                                                                                                                               |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 1 the fixture contributes one entry: no pinned test fails            | `registry-expect.test.ts` "holds the composed events with the sample among them", "leaves the first-party assertions as they were" |
| 2 a kernel entry replaced at the same count: the pin names both keys | "names both keys, although the count is unchanged"; the sabotage below, on the real registry                                       |
| 3 no bare count on a composed registry                               | `registry-pins.test.ts`, with its controls                                                                                         |

**Verified:** `test/endpoint/_meta`, `test/unit`, `test/contract` and `src`: 390 files, 4 349 tests,
all green. The two new test files have 4 and 6 cases. Lint and the test typecheck are clean.

**Sabotage, each on the committed code, restored with `git checkout --` and its hash checked (five,
five caught):**

- **A pin comes back** (`toHaveLength(19)` on the field types): the guard names
  `field-registry.test.ts:286`.
- **A kernel event renamed** (`account.phone_change_requested` → `…_asked`, the count unchanged): the
  registry test names both keys. My first try renamed `account.welcome`, which an older
  `arrayContaining` list above it caught first, so it proved nothing about the new assertion; the
  second event is named by the new one alone.
- **The scanner blinded to counts under 1 000:** the positive control fails.
- **The helper stops checking the modules' entries:** "names a module's entry that is missing" fails.

## T72.9 — A feature switched off stops its work, not only its routes (#1197)

A route group gated on a feature answers 404 the moment the feature is off. Everything else the
feature does kept going: the worker's sweeps, the notifications its surfaces send, and, for three
features, everything at all. `two_factor`, `sms_notifications` and `web_push_notifications` were
declared, shown on the panel, and **read by nothing**.

**The principle** ("off is not serving, never not governed", T72.7's rule for a module, applied to a
feature): a feature that is off stops serving, and stops starting new work. It does not stop owing
somebody the news of what already happened, and it does not strip what a person already has.

### Schedules (AC1, AC4)

Every schedule in a manifest now says whether a switch stops it: `feature`, the feature it serves,
or `alwaysRuns`, the reason it runs regardless. Exactly one, refused at `defineModule` otherwise,
and a schedule's feature must be one its unit, a dependency or the kernel declares.

| Schedule                                                                  | Declares                                                     |
| ------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `exchange-rate`, `commerce-ops-alert`, `price-sample`, `watchlist-alerts` | `feature: "catalog"`                                         |
| `order-auto-transition`, `order-close-sweep`                              | `feature: "checkout"`                                        |
| `reservation-release`                                                     | `alwaysRuns`: held stock is released; draft expiry waits     |
| `subscription-lifecycle`, `invoice-render-sweep`                          | `alwaysRuns`: contracts, and the deletion of expired renders |
| the kernel's six, content's three                                         | `alwaysRuns`, each with its reason                           |

`skipWhenFeatureOff(job)` (`src/services/features/scheduled-runs.ts`) is the first line of each
gated processor. It judges a run the scheduler started, found by its scheduler id
(`repeatJobKey`) on its own queue, and never a one-off job someone enqueued on purpose. The skip is
logged, so a switch that is off is told apart from a sweep that found nothing due. The schedule
stays installed: re-enabling needs no restart, and the next run does the work that waited,
because a sweep selects what is due, not what is new. AC4 is a real effect, not a spy: a finished
order 400 days old stays open while checkout is off, and is closed by the first run after.

`isFeatureEnabled` moved to `src/services/features/feature-state.ts`: `notify()` now reads it, and
`feature-flags.service.ts` sends a notification when a feature is toggled, which would have been a
cycle. The service re-exports all three names.

### Notifications (AC2)

An event names the feature it belongs to, `feature`, as a string or as a function of its context:
a UGC event is a review's or a comment's by its `kind`, so `ugc.replied` and `ugc.reported.ops` now
pass `kind` (the reply's thread is the parent's). While the feature is off `notify()` drops the
event before a delivery is written, and logs `{ eventKey, feature }`. A UGC event with no `kind` is
sent: the direction a producer that forgot the variable should fail in is one mail too many.

Tagged: newsletter, forms, cases, public profiles, reviews and comments, the catalogue's
favourites and back-in-stock, the exchange-rate and tax-rate alerts (catalog), the unquotable
shipping rate (shipping), the abandoned cart (cart), the dormant customer (checkout). **Untagged,
on purpose:** orders, refunds, wallets, claims, memberships, invoices, the kernel's security and
account events, and a held piece's expiry: money, security and a promise already made. A string
feature must be reachable from the unit that contributes the event, refused at the registry.

The operator's test sends read the same switch from the same function (`eventFeatureOff`,
`src/services/notifications/event-feature.ts`): `testEventForAdmin` says it reads "the switches,
in the order `notify()` reads them", and `notify()` now reads this one first.

### The eight features no route group gates

| Feature                  | Before                                 | Now                                                                                                                                                                  |
| ------------------------ | -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `two_factor`             | read by nothing                        | the four **enrolment** routes answer 404 (`requireFeature`); status, disable, recovery codes, passkeys, trusted devices, step-up and the sign-in challenge unchanged |
| `sms_notifications`      | read by nothing                        | `CHANNEL_KIND_FEATURE.sms`: the send, the worker and the test sends skip it; an SMS channel cannot be created; a phone change is refused                             |
| `web_push_notifications` | read by nothing                        | `CHANNEL_KIND_FEATURE.push`, as SMS; `POST /me/push-devices` answers 404, the list and the delete do not                                                             |
| `scheduled_exports`      | service-level (M57 AC11)               | unchanged, and now held by the guard below                                                                                                                           |
| `content_automation`     | service-level (`automation/invoke.ts`) | unchanged: every model invocation passes through it, which is the whole switch                                                                                       |
| `image_description`      | service-level (`assist.service.ts`)    | unchanged: one action on a shared route, so a route gate would take the others with it                                                                               |
| `reviews`, `comments`    | per route on one content plugin        | unchanged; the local gate is now the shared `requireFeature`                                                                                                         |

**Why two-factor off does not strip two-factor.** A switch that removed every account's second
factor at once is the first switch an attacker holding the panel would throw. Off stops new
enrolment. A factor somebody has goes on protecting them. The toggle already refuses to switch 2FA
off while an admin role requires it; a policy set to `required` afterwards would have shown an
unenrolled account a prompt whose every button answers 404, so `resolveTwoFactorStatus` surfaces
`off` to such an account while enrolment is off. The step-up guard reads the policy directly and
is unchanged.

**One check for a kind, five places that ask it.** `kindStoppedBecause(kind)` (`limits.ts`) answers
with the kind's feature, then the kill switch over a metered kind, as `{ by, reason }`. The send
path, the delivery worker (a message queued before the switch went off), the template test send,
the event test send and the channel test send all read it. The last two called the provider
directly, past the kill switch as well, so a test SMS was sent while metered channels were
switched off; they now answer `blockedBy: "feature_off" | "kill_switch"`. **The kill switch had
no test anywhere**; it has four now.

### The guard

`test/endpoint/_meta/feature-gates.test.ts`: every optional feature every first-party unit
declares is read by something: a route group's `feature`, a schedule's, an event's, a channel
kind's, or a gate call in `src` (`isFeatureEnabled`, `assertFeatureEnabled`, `requireFeature`,
`featureGated`) whose first argument is a literal or a constant declared as one, read from the
syntax tree. It names the site of each of the eight above, so moving one is a decision, and it is
held to controls: a probe feature is reported, and without `schedule.service.ts` the scheduled
exports are, which proves the constant resolution is what keeps them off the list.

| AC                                                                 | Test                                                                                                           |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| 1 a gated schedule returns before a query while its feature is off | `scheduled-runs.test.ts` "a run returns before any query while its feature is off", one case per schedule      |
| 2 `notify()` drops an event whose feature is off, and logs it      | `notify-feature.test.ts`                                                                                       |
| 3 each of the eight features is honoured, or its reason is stated  | `feature-gates.test.ts`, `two-factor-feature.test.ts`, `channel-kind-features.test.ts`, `push-devices.test.ts` |
| 4 the next run after re-enabling does the work                     | `scheduled-runs.test.ts` "closes the order that became due while checkout was off"                             |

**Verified:** the full suite, 1 218 files and 16 292 tests: two failures, both mine and both fixed
(the 2FA switch test declared cross-cutting, and `docs/modules.md` one line over its budget: a
trailing newline makes 249 lines 250 pieces), then the 105 files around them re-run green. The new
files hold 11 (`scheduled-runs`), 5 (`notify-feature`), 11 (`channel-kind-features`), 8
(`two-factor-feature`) and 6 (`feature-gates`) cases; the registry, push-device and phone-change
files gained 2 each. Lint, both typechecks and every generator check are clean.

**Sabotage, each on the committed code, restored with `git checkout --` and its hash checked (nine,
nine caught):**

- **The order-close sweep ignores its switch:** its AC1 case, the AC1 statement and AC4 fail. The
  first run caught it in two of them; the AC1 statement stayed green, because with no close window
  set the sweep stops before it reads an order. It is given a window now, and fails too: a green
  test that could not have seen the defect.
- **Reservation release expires drafts whatever checkout says:** both release cases fail.
- **`notify()` drops nothing:** both drops fail, and so do the two test sends that read the event's
  feature.
- **2FA enrolment ungated:** the four enrolment routes and the re-enable case fail, and the guard's
  list of sites no longer holds.
- **A kind's feature is not read** (`kindStoppedBecause`): the send, the worker, the three test sends
  and the phone change's refusal fail; the kill-switch cases do not, which is right.
- **The scanner reads no gate call:** the guard names the six features enforced below a group, and
  its positive controls fail.
- **The registry lets an event's feature be unreachable**, and **a schedule may declare neither:**
  each is named by its own case.

**Found on the way, filed and fixed on its own:** an SMS addressed to a phone number is sent to
nobody and recorded nowhere (#1289): the send path parses recipients as email addresses only, so
the phone change's code (#1086) has never been sent on a real instance. Its tests mock `notify`,
and say so. This task's SMS cases go through the paths that do not address by phone; the send path
is held on push, which addresses the account.

## #1289 — An SMS addressed to a phone number was sent to nobody (found in T72.9)

`notify()` read every recipient through `parseEmailList`, which keeps only email addresses. A
phone number was dropped before anything was written, so the route group resolved nobody and
returned without a delivery row. The one event sent by SMS, the phone change's code (#1086), is
addressed to the new number: on a real instance the code was never sent, and nothing recorded
that. It failed closed (the account keeps its number) and exposed nothing, but the feature did not
work. The phone change's own tests mock `notify`, and their header says so.

The same reading had a second half: whatever the recipient was, it went to whichever kind was
routed, so an email address on an SMS route was queued to the gateway as its destination.

**Fix:** a recipient is an email address or an E.164 number (`normalisePhoneNumber`, the one the
gateway dials with, so `0039 340 …` is `+39340…`), and each kind takes the shape it can deliver to,
declared as `CHANNEL_ADDRESS`, a `Record` over every kind beside `CHANNEL_ADDRESSING`. A recipient
of the other shape is a recorded SKIP naming the kind (`no phone number for the sms kind`), for an
addressed recipient and a guest alike.

**Tests:** `test/integration/notify-phone-addressing.test.ts`, six cases, all failing before the
fix: the code queued to the number and recorded; a number written with spaces and `00`; an email
address on the SMS route skipped, where it used to be queued to the gateway; a number beside an
address on an email route, the number skipped and the address mailed; every kind answered; and
the phone change end to end with `notify` real, the code to the new number and the notice to the
account's address. The 168 files that touch SMS or guest recipients pass.

**Sabotage, on the committed code, restored with `git checkout --` and its hash checked (two, two
caught):** phones parsed as email addresses again fails the four cases that address a number; the
shape check switched off fails the two that give a kind the wrong shape.

## T72.10 — The fixture module contributes to every slot (#1198)

The proof, from outside `src/`, that a module can use every extension slot: the test M77 runs
against a real project. `test/fixtures/modules/sample/` gains one entry in each of the 29 slots a
module outside the core may fill (`contributions.ts`), a public route that refuses in its own
messages, and an admin route its own capability guards. Its model, capability, catalogue, reference
data and recipe are among them.

`test/contract/extension-slots.test.ts` builds two apps and two compositions over the same three
first-party modules, one with the sample and one without it, and makes one observation per slot
**at its point of use**, through a route where one reads the slot and through the service that
reads it where none does. Each observation runs on both sides and must be true with the sample and
false without it:

| Slots                                                                                                               | Observed                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `referenceData`, `recipes`                                                                                          | the sync writes the sample's setting and the admin API reads it back; the recipe registry ships the sample's recipe and the engine applies it                |
| `preferences`, `navGroups`, `adminSearch`, `dashboardWidgets`, `reports`, `exporters`, `importers`, `assistActions` | `/me/preferences`, the sidebar, a search that runs the sample's provider, the widget's value, the report's rows, and the three admin lists                   |
| `bulkActions`                                                                                                       | offered on `users`, then run on the selected row                                                                                                             |
| `notificationEvents`                                                                                                | synced, sent through `notify()`, delivered by the worker into an inbox with the template's text                                                              |
| `fieldTypes`, `contentFilters`, `salePanels`                                                                        | a profile field of the sample's type is writable; the filter is listed; the panel is on the sale rules                                                       |
| `reminderScanners`, `sitemap`                                                                                       | the scheduler asks the scanner and claims its occurrence; the sitemap holds the sample's path                                                                |
| `orderEffects`, `claimEffects`                                                                                      | the guard named on a transition refuses it with the sample's reason; a stored claim guard passes the boot's check                                            |
| `paymentProviders`, `shippingProviders`, `shippingRules`, `couponRules`                                             | the webhook finds the gateway (401 to a bad signature, 404 without); the carrier is listed; a method and a coupon naming the sample's rule type are accepted |
| `translationProviders`, `generationProviders`, `visionProviders`                                                    | a configured provider row resolves to the sample's adapter                                                                                                   |
| `capabilities`                                                                                                      | granted by the sync, owned by `sample` in the catalogue, and guarding the sample's route                                                                     |
| `locales`, `messages`                                                                                               | a request in `eo` is answered in it; the catalogue string resolves in `fa`                                                                                   |

Beside the table: the sample's route refuses in English and in Persian from its own catalogue (the
same key is only a key without it), and its capability lets the holder through and refuses an
editor. A completeness case holds the table's keys, and the sample's contributions, to the open
slots minus `models`, so a slot opened later without an observation fails here.

`models` is the one slot the sample does not fill: an outside module composed with a model is
refused until M77 gives it a governed home, and the test asserts that refusal naming the model. The
model-keyed guards covering the sample's model (AC2) are `model-slots.test.ts`'s (T72.7), including
the phase-2 exit criterion that removing its `scoped-tables` classification turns the guard red.

**AC3:** `SlotInfo` gains `fromOutside`, rendered as a _From outside_ column on
`docs/extension-points.md` beside the contract test, with a paragraph saying what each proves. A
case here holds every open slot's row to both links and both files to existing.

**Found on the way:** the recipe validator refused the sample's recipe until it was marked
`demo: true`, since only a demonstration may create an account. `expectRegistry` (T72.8) read
`FIRST_PARTY_MODULES` as the owners it accepts, so inside a composition with the sample it flagged
the sample's own field type. It now defaults to the owners of the composition in force, and to the
first-party modules outside one.

**Tests:** 34 in `extension-slots.test.ts`. The 12 files that touch the sample, the catalogue or
`expectRegistry` pass (182 tests).

**Sabotage, on the committed code, restored with `git checkout --` and its hash checked (seven, seven
caught; one first aimed at the wrong function):**

- The sidebar built from the core's own groups, not the composition's: `navGroups` fails. The
  first attempt changed `allNavGroups()`, which only the preference check reads, and all 34 passed;
  the sidebar is `filterNavForCapabilities`, and aimed there it is caught.
- The catalogue lookup reading the core's catalogues: `messages`, the refusal in the sample's own
  words, and `salePanels` (whose title is the sample's string) fail.
- `composedDerived` answering every composition with the first one it built, a registry leaking a
  module into an app that does not have it: 24 fail, each on the side **without** the sample. The
  ten that pass read no derived registry (the sync, the recipe engine, the effects, the capability
  catalogue) or are not observations.
- `dashboardWidgets` removed from the sample's contributions: the completeness case and the
  widget's observation fail.
- `fromOutside` dropped from one slot of the catalogue: the AC3 case fails.
- The sample model's `scope` removed: seven of `model-slots.test.ts`'s cases fail (the phase-2
  exit criterion).

## IDEA-72.1, IDEA-72.2: decided (#1199, #1200)

- **IDEA-72.1, `GET /admin/extension-points`: folded into M74 T74.5 (#1217).** What an instance
  composed is T74.5's question ("what is this instance running?"), and T74.5 builds `/admin/system/*`
  and settles its gate. A composition is fingerprinting detail. Spring Boot's actuator exposes only
  `health` by default because "Endpoints may contain sensitive information, you should carefully
  consider when to expose them"
  ([Spring Boot, Endpoints](https://docs.spring.io/spring-boot/reference/actuator/endpoints.html)).
  Until M77, the live list also differs from `docs/extension-points.md` only by the modules
  switched off. T74.5 gains `GET /admin/system/extension-points` behind the same gate, and AC6. The
  issue's criteria were re-synced (`ac-drift --fix`), and the fold was noted on #1217.
- **IDEA-72.2, deprecation metadata per slot: closed, already M76 T76.7 (#1243).** T76.7 gives every
  point `stability`, `since`, `deprecatedIn` and `replacement`, and a deprecated point a warning and a
  counter in `/admin/system/info`. `since` needs M74's version scheme, and no slot is deprecated yet.

## Gate after M72

Run on `62dea23e`: **12 of 14 steps green**. The suite: 1 220 files, **16 320 passed, 1 failed and
11 skipped** of 16 332, in 1 430 s.

- **`spec:diff` fails as intended.** Four breaking changes. The first is T71.8's, recorded at the M71
  gate. The other three are T72.9's two `blockedBy` values: on the channel test and the event test,
  both in their row of `docs/api-versioning.md`, and on `POST /admin/notifications/channels/{id}/verify`,
  which shares the result's schema and never returns either. A sentence now says so. The one
  "unclassified" operation is M69's wording, reviewed at the M71 gate.
- **The one failure was a timer, not a regression, and is fixed (`d95985a0`).** The showcase
  recipe's apply-then-remove found `sitemap_shards` changed. It passed alone three times out of
  three. The sitemap is rebuilt 30 seconds after a content write, on a timer the module holds, so a
  rebuild an earlier test in the file asked for fired inside that test's comparison when the machine
  was loaded. The shared digest now leaves the table out, named with its reason: the shards are
  rendered from the entries, which are compared. `test/integration/table-fingerprint.test.ts` runs
  the rebuild between two digests instead of waiting for load to do it. With the exclusion removed,
  all three of its cases fail, and the first fails with the gate's own diff, `[ 'sitemap_shards' ]`.
- The suite is not re-run for this alone: the full gate runs again before the push, after the four
  bug fixes that follow.

## #1278 — The back-in-stock waitlist told nobody

M38 T38.6a shipped the rule, as many people as there is stock and oldest first, and tested it by
calling the service. Nothing else called it: no restock told anybody, no schedule noticed a lapsed
claim, and a buyer stayed on the list. Found by M69 T69.6 against the product overview. Fixing it
found a second half: **the join could not be used.** It required a unit id, and no public response
carries one.

- **The sweep is the path** (`waitlist-sweep`, commerce, every minute, feature `catalog`). Stock
  comes back inside the transaction of whatever brought it: a delivery, a cancelled order, a
  returned claim, an import, a released hold. A call from each writer is a call each can forget,
  which is how this shipped; a call before the commit reads the old stock. The sweep reads what
  committed, so a rolled-back restock is never announced. This is the transactional outbox's polling
  publisher, with the waitlist rows as the outbox, and it is the precedent `watchlist-alerts` set
  ("detection is a sweep and never the price write"). One indexed read of units with stock for sale
  and somebody untold; nothing on almost every run.
- **On commerce's own queue, `reservation-release`**, not the kernel's reminder queue. The first cut
  put it there, and `i18n-slots.test.ts` caught the kernel's worker now reaching a commerce key:
  one more kernel-imports-a-module edge, which M76 T76.2 is removing. The stock clock's queue fits
  besides, since a released hold is one of the restocks.
- **"For sale", not the stockroom figure:** an `in_stock` unit's quantity above its stop-sell
  threshold. A piece in a cart and stock at the stop line are not announced.
- **A purchase takes the buyer off** (AC8): `effect.mark_pieces_sold`, in the sale's transaction,
  by the order's address or its account. Paid, not placed: an unpaid order that lapses is not a
  purchase.
- **Join by the product** (`productEntryId`, or `productUnitId`, exactly one). A published product's
  own unit; a draft is answered as no product. The 404 now names a product unit; its text said
  "unit of measure", which no caller meant.

**Guards that asked for decisions:** `unitOfProduct` added to the unscoped reads (a public join,
addressed, no list) and to the published-status reads; `effects.ts` pinned as a caller of
`ensureImplicitUnit` (the pin's own reason, "inside the transaction that is selling it", is this
case); the sweep's parent-read exemption deleted, because its read now goes through the unit.

**Tests:** `test/integration/waitlist-restock.test.ts` (6), all failing before the fix: a delivery
told at the next sweep and once; a held piece not announced, then announced when released; the
stop-sell line; a join by product told like any other; a paid order takes its buyer off and a
restock tells the next; the schedule is commerce's, on the catalogue's switch. The endpoint file
gains S11 to S13 (by product, draft as nothing, one id of two). `scheduled-runs.test.ts` holds the
new schedule to AC1 (no query while the catalogue is off). 454 affected files pass.

**Sabotage, on the committed code, restored with `git checkout --` and its hash checked (six, six
caught; one only after a test was added):** the worker not dispatching the job name fails all six
restock cases; the purchase effect not marking fails the purchase case; the join not requiring a
published product fails S12; the worker's feature check removed fails the schedule's AC1 case; the
for-sale rule reduced to the quantity fails the stop-sell case. **The availability check alone
removed passed everything:** the sweep filters held units before it calls the service, so no sweep
test could see the service's own check. `ac3e4f94` asks the service directly, and the same
sabotage now fails it.

## #1279 — An operator could not grant or revoke a membership (+ #1290, its QA bundle)

`grantMembership` and `revokeMembership` shipped with M48 T48.1d, audited, notifying, tested, and
no route reached them: a granted membership could only be made in the database by hand, while the
overview said "purchased or granted by an operator". `subscriptions:manage` had been declared for
the day a route checked it (#691).

| Route                                                                                    | Permission              |
| ---------------------------------------------------------------------------------------- | ----------------------- |
| `GET /admin/commerce/customers/{userId}/memberships`                                     | `subscriptions.list`    |
| `POST /admin/commerce/customers/{userId}/memberships` (`planId`, `reason`, `endsAt?`)    | `subscriptions.process` |
| `POST /admin/commerce/customers/{userId}/memberships/{subscriptionId}/revoke` (`reason`) | `subscriptions.process` |

- **Beside the customer's groups**, under commerce's `/admin/commerce/customers/{userId}`, not the
  kernel's `/admin/users`: a module's operator surface is its own. The issue suggested the latter.
- **Revoke is a POST, not a DELETE:** it carries a required reason, and RFC 9110 §9.3.5 says a
  client SHOULD NOT send content in a DELETE unless the origin said it would be supported; and
  nothing is deleted, the membership is `CANCELLED` and kept.
- **A membership named under another customer's path is a 404** and is not touched:
  `revokeMembership` takes the customer the caller named.
- **Named controller handlers** (`admin-customer-membership.controller.ts`), not inline ones: two
  ratchets (`operator-reach`, `thrown-status-declarations`) cannot see an inline handler, and the
  first cut raised both by three.

**Guards that asked for decisions:** `subscriptions` joins the permission census's COLLAPSED list
(one grant carries the read and the grant; a read-only role is the split an issue would ask for);
the boot-cost pins move by three (`/admin/commerce` 10 → 13, commerce 224 → 227); the endpoints
are a new QA bundle, **T30.204**, appended by number with its under-floor reason, and its task
issue **#1290** was minted from the M30 document, since only a task or idea id keys an issue.

**Tests:** `test/endpoint/admin/customer-memberships.test.ts` (14), 13 failing before the fix
(the fourteenth asserts a 404 the missing route also gave). Each scenario ends at what the customer
can reach, or at who was refused: an operator with `settings:manage`, which edits the price list,
cannot give a membership away. The 402 affected files pass.

**Sabotage, on the committed code, restored with `git checkout --` and its hash checked (four,
four caught):** the grant gated on the plans' own permission fails S6 (a price-list editor gives a
membership away) and ten more; the revoke's customer check removed fails the cross-customer 404;
`endsAt` dropped fails the fixed-end grant; the list without its customer fails "another
customer's are not in it".

**Tenancy, added after #1280's sabotage found it missing (`6d933e5c`):** neither file acted from a
second organisation, so nothing would have failed without the scope. Two scenarios now do, with an
operator holding the same capability in another organisation (16 tests). Each of the three
organisation filters removed on its own fails its own assertion: the plan lookup in
`grantMembership` fails the grant's 404, the filter in `listSubscriptionsFor` fails the empty list,
and the one in `revokeMembership` fails the revoke's 404.

## #1280 — A unit's stock thresholds could not be set (+ #1291, its QA bundle)

`ProductUnit.lowStockThreshold` and `stopSellThreshold` (M38 T38.4a) were read by the low-stock
alert and by the stop-sell rule, and written by nothing, so neither ever armed. No response carried
a unit's id either, so an operator had nothing to set them on.

| Route                                                                                                      | Permission         |
| ---------------------------------------------------------------------------------------------------------- | ------------------ |
| `GET /admin/inventory/products/{entryId}/units`                                                            | `inventory.view`   |
| `PATCH /admin/inventory/units/{id}/thresholds` (`lowStockThreshold?`, `stopSellThreshold?`, `null` clears) | `inventory.config` |

- **Stop-sell never above low-stock**, checked against what the unit will hold after the write,
  not the body alone: a sale that stops before anybody was warned is the one combination nobody
  means. A 422 naming `stopSellThreshold`.
- **Audited with both sides** (`product_unit.thresholds`, a new action and target), so a loosened
  threshold can be told from one set.
- **Any translation of the product answers the same list:** stock belongs to the translation group.
- **`tracksQuantity` is not writable here.** Whether a unit counts stock or is one piece changes how
  holds work, and belongs with variants (#1281).

**Guards that asked for decisions:** the units list is exempt from pagination with its reason (one
product's units, read whole); the two endpoints split from T30.82, which they took to twelve, as
a new bundle **T30.205** with its task issue **#1291**; boot-cost `/admin/inventory` 6 → 8,
commerce 227 → 229; named controller handlers (`admin-product-unit.controller.ts`).

**Tests:** `test/endpoint/admin/product-units.test.ts` (10), 8 failing before the fix (the other
two assert a 404 the missing route also gave). Each write ends at what it arms: the ops-alert
sweep counts the unit, and a hold at the stop line is refused. The 385 affected files pass.

**Sabotage, on the committed code, restored with `git checkout --` and its hash checked (five,
five caught, one of them only after a test was added):** the stop-above-low rule checked against
the body alone fails S4 (a stop of 3 against a stored warning of 2 is accepted); the audit removed
fails S1; `null` read as "leave it" fails S3. The fourth, the organisation scope, was first built
wrong (an ignored extra argument that changed nothing), and building it right showed that no test
acted from another organisation. **S8** now does (`6d933e5c`, 11 tests): an operator of a second
organisation, holding `settings:manage` there, gets a 404 from both routes and the unit is
unchanged. The scope removed from the product lookup fails it, and removed from the unit lookup
fails it again, each on its own.

## #1286 — The catalogue filters on the product type's own fields (breaking)

The public catalogue named four product fields in code — a colour, a material, a condition and one
former client's own attribute — as filters, facets, query parameters and response keys. A shop built
from the first-party recipes had a filter for a field it did not have; a shop with another catalogue
could not filter on its own fields without a code change.

| Surface                                        | Before                      | After                                                                                      |
| ---------------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------ |
| `GET /catalog/products`, `GET /catalog/facets` | four named query parameters | `attribute=key:value`, repeatable; the four are refused as unknown                         |
| `GET /catalog/facets` response                 | four named arrays           | `attributes: [{ key, label, options: [{ value, label, count }] }]`, labels localised       |
| `POST`/`PATCH /admin/content-fields` `config`  | `facet` dropped in silence  | `facet: true` stored on a SELECT; a 422 on a MULTISELECT, inside a GROUP, or not a boolean |

- **Declared on the field definition,** as Magento's "Use in Layered Navigation" and a Shopify
  storefront filter are. Saleor's changelog removes its equivalent flag in 3.24 (unreleased) because
  Saleor never read it; this one is read on every filtered request, as the filter's allow-list.
- **One registry filter, `attribute`,** shaped like the content list's `fields`: the keys it may name
  arrive in the request's `fieldKeys`, never from module state (#933). Two values of one key widen
  and different keys narrow, the rule Shopify documents; the registry's last-value rule is for a
  filter sent twice, and this is one filter whose value is a list. Unindexed and bounded at 50 000
  rows, the bound the four fixed dimensions carried.
- **The public allow-list is `allowedFilterFieldKeys`,** so a field with a read permission is neither
  a filter nor a facet, and no second place reads a field permission (the first cut did, and
  `field-permission.test.ts` refused it).
- **Facets cache:** the reader's locale joins the key, and the prefix moves to `facets:v2:` because the
  cached answer's shape changed. A newly marked field reaches the sidebar within the 60 s TTL; the
  listing reads the product type only when a request names an attribute.
- **The shop recipe marks colour, material and condition,** so a shop keeps them. An instance whose
  fields predate this change marks each once with `PATCH /admin/content-fields/{id}`; there is no
  data migration, because one that marked fields by name would put the names back in the core.
- `neutrality:check` gains `demo-attribute`, and #1286's own title was renamed on the tracker so the
  generated `docs/ISSUES.md` does not carry the name.

**Guards that asked for decisions:** `field-permission.test.ts` (answered by reusing
`allowedFilterFieldKeys`, not by an exemption); `registry-pins.test.ts` twice (two size pins became a
member list and an exact SQL text); `list-pagination-contract` (`facetsResponseSchema` exempt with its
reason: counts beside the catalogue, not a page of it — the old arrays passed only because they were
written through a shared constant the sweep does not follow). The one-of-one golden master was
re-captured for `catalog.facets` alone, with the note its own rule requires; every other surface is
byte-identical. `test/fixtures/seed-structure.json` loses the retired field's line: that field list is
already declared different as a whole, so the comparison's result is unchanged.

**Tests:** `test/endpoint/public/catalog.test.ts` S30–S33 (a field no code names filters and counts;
the refusals; 🔒 a readable-only-with-permission field; Persian labels and a second cache entry), the
facet scenarios moved onto `attributes`; `test/integration/product-query.test.ts` (four new, the
oracle extended to the attribute dimensions); `test/unit/filter-registry.test.ts` S9a/S9b;
`test/endpoint/admin/content-fields.test.ts` S12; the validator's unit case; the shop recipe's facets
in `first-party-recipes.test.ts`. 343 affected files, 3 788 tests pass.

**Sabotage, on the committed code, restored with `git checkout --` and its hash checked (seven, seven
caught):** the unknown-key refusal removed fails five (S9b, S31, S32 and two integration cases); the
read-permission filter removed fails both 🔒 cases; one key's values ANDed instead of ORed fails S9a,
S30 and the widening case; the validator dropping the flag fails its unit case, S12 and the shop
recipe's facets; the locale out of the cache key fails S33; the attributes not counted fails eight;
a retired definition kept as a facet fails its case.

## Found reading the unit paths for #1281: three price defects, and two gaps in this branch's own fixes

Surveying every reader and writer of `ProductUnit` for the variants breakdown found five things that
were wrong now, not only for variants. Each has its own issue or rides its parent's, its own
commit, a test that failed before the fix, and sabotage on the committed code.

| Issue           | What was wrong                                                                                                                                                                                                                                                                                                                                                | Fix                                                                                                                                                                                   |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **#1294**       | The first migration's partial index `(entry, currency) WHERE no price list` was never widened to units, so a unit's base-price override could not exist beside the product's price (the import reported it as an unexplained write failure). And M38's four-column unique treats NULL as distinct, so two product rows for one price list were both accepted. | One index, `NULLS NOT DISTINCT` (Postgres 15+, as `stocktake_lines`), under the name `@@unique` gives it; the migration stops with a message rather than choosing between duplicates. |
| **#1292** 🔒    | The price import resolved a row's unit code across the whole instance and compared only the product's organisation, so a row could attach an override to another product's unit, another organisation's included, reported as created.                                                                                                                        | The code is looked up among the row's own product's units (its translation group), in the match, the validation and the create.                                                       |
| **#1293**       | `saveEntryPrice` (behind `PUT /admin/entries/{id}/prices`) found its row without `productUnitId: null`, so editing the product's price could update a unit's override and write no history bar.                                                                                                                                                               | The lookup names the product row; the unused `findEntryPrice` with the same omission is deleted.                                                                                      |
| #1278 follow-up | A waitlist join by unit id took any unit — a draft's, a deleted product's, or one with no product — where the product-id path refused a draft.                                                                                                                                                                                                                | The unit's product must be live and published; the same 404 as no unit.                                                                                                               |
| #1280 follow-up | The units list never minted the product's own unit, so a product not yet sold listed nothing and had no unit to set thresholds on. #1280's own fixture minted it, which hid it.                                                                                                                                                                               | The list materialises the unit every product has (idempotent) after its scoped read; a non-product is a 404; the route declares the mint's 409/422 as the cart's add does.            |

**Guards that asked for decisions:** `organization-scope-reads` three times (the import's new
`unitOfProduct` and the waitlist's `publishedUnit` recorded with reasons, both narrower than the
organisation; `ensureImplicitUnit`'s caller pin gains the units list, and its reason now says so);
`entry-template-publish` (the joinable-product predicate moved into a named function, `ef83cf87`,
because the walker attributes a module constant to the function above it);
`thrown-status-declarations` (409/422 on `GET /admin/inventory/products/{entryId}/units`).

**Sabotage (committed code, restored with `git checkout --`, hash checked): nine, nine caught.**

- #1294: the index without `NULLS NOT DISTINCT` fails two cases; the old partial index kept fails all three.
- #1292: the unit looked up by code alone.
- #1293: the lookup without the unit.
- #1278: any unit by id.
- #1280: no mint, and the mint for any entry.

🔴 **A migration cannot be sabotaged by editing it.** `prisma migrate deploy` applies only pending
migrations, so the test template kept the committed index and both #1294 sabotages first passed,
green for the wrong reason. They were caught once the template (`quarkino_core_test_tpl`) was
dropped, so the harness rebuilt it from the edited file. The template was rebuilt again from the
committed file afterwards.

## The final gate (2026-09-29)

**13 of 14 commands passed; `spec:diff` failed by design.** Every other step passed: typecheck, lint,
build, licences, neutrality, format, the six generator checks and the tests.

- **Tests:** 1 225 files, **16 385 passed**, 11 skipped, in 1 233 s at `TEST_WORKERS=5`. Against
  the baseline, that is 62 more files and 890 more tests.
- **`spec:diff`: 8 breaking changes, each recorded in `docs/api-versioning.md`:**
  - T71.8: the removed 422 on `POST /admin/content-types`.
  - T72.9: `blockedBy` gains `feature_off` and `kill_switch` on three notification test routes.
  - #1286: the four facet arrays leave `GET /catalog/facets`.
- One route is unclassified: `POST /cart/gift`. Its only change is its summary text, which lost a
  client's word in M69.

The merge request carries `breaking-change`.

## Close-out

Every task, bug and idea closes by its own commit's message. Each epic closes by one of the four
commits that record its milestone here, because the description of a merge request reaches only
four references.

- **M69 — Clean Slate** is complete: T69.1–T69.7, IDEA-69.1, #1275, #1276, #1277, #1282;
  IDEA-69.2 is deferred.
- **M70 — Module Contract & Composition** is complete: T70.0–T70.9; IDEA-70.1 folded into M74 T74.5, IDEA-70.2 deferred.
- **M71 — Data Lifecycle** is complete: T71.1–T71.12, IDEA-71.1, #1284, #1285; IDEA-71.2–71.4 wait in the backlog.
- **M72 — Open Registries & Module-aware Guards** is complete: T72.1–T72.10, #1289; IDEA-72.1 folded into M74, IDEA-72.2 into M76, IDEA-72.3 and IDEA-72.4 wait for the owner.

## Registries and pinned counts touched

- `scripts/gate/definition.ts`: 11 → 12 steps (T69.1) → 13 (`gen:modules:check`, T70.2) → **14** (`gen:extension-points:check`, T72.1).
- `scripts/neutrality/baseline.json`: 131 / 394 → (T69.2) 121 / 318 → (T69.3) 16 / 31 → (T69.4) 0 / 0 → **deleted** (T69.7).
- `scripts/neutrality/policy.ts`: 11 → 14 terms (T69.3), each with `history` where an incident named it.
- `test/fixtures/seed-structure.json` (new): the seed's shape, AFTER M69.
- `scripts/neutrality/policy.ts`: `IMAGE_HOMES` (new, one home: `test/fixtures/`), #1275.
- `PROVISIONED_SECRETS`: 2 → 3 (`address_hash_key`, #1277); `ENV_SECRET_KEYS`: 3 → 4 (`OTP_PEPPER`, T69.5).
- `test/endpoint/_meta/storefront-reads.test.ts` `NOT_NARROWED`: + `POST /newsletter/subscribe` (#1275).
- `test/contract/boot-cost.test.ts` (new, T70.0): `SERIALIZER_PAIRS` 4 735 (ceiling 4 985, 24 members) and `ROUTES_BY_PREFIX` (110 prefixes, 771 routes), both 2026-09-28.
- `test/contract/boot-cost.test.ts` `ROUTES_BY_MODULE` (new, T70.4): kernel 304, content 166, commerce 224, engagement 70, `(plugin)` 7.
- `test/endpoint/_meta/manifest-groups.ts` (new, T70.4): the one parse of the manifests' route groups, for the meta tests that walk route files by text.
- `test/unit/queue-names.test.ts` (new, T70.5): the 23 `QueueName` strings, byte for byte.
- `test/helpers/queue-mocks.ts`: + `unscheduleJob` (the export list is asserted against `queues.ts`).
- `src/lib/request-context.ts`: + `installedFeatures` (T70.6), the fifth field, with its argument.
- `features:v1:states` → `features:v2:stored` (T70.6): the cache holds rows, not a resolved map.
- `test/helpers/source-layers.ts` (new, T70.7): where each layer lives, in both layouts; every path-based guard asks it.
- `WorkerEntry.queue` / `ScheduleEntry.queue`: `QueueNameValue` → `QueueId` (T70.8), so a module brings its own queue.
- `test/helpers/rate-limit-walk.ts` (new, T70.8): the policy walk's two checks, shared by the core's walk and the composed app's.
- `docs/modules-inventory.md` (new, T70.9): the whole inventory, generated; `docs/modules.md` keeps the summary.
- `test/endpoint/_meta/test-doubles.test.ts` `DECLARED_PARTIAL_DOUBLES`: + the sample fixture (T70.9), which uses the real connection.
- `test/endpoint/_meta/text-files.test.ts` (new, moved from `message-params-bound.test.ts`): the control-byte rule over every tracked file; `DECLARED_ENCODINGS` holds the Latin-1 import fixture.
- `docs/decisions/D-003-data-lifecycle.md` appendix (new, T71.1): 49 seed steps and 101 migration statements, held to `scripts/data-lifecycle/inventory.ts` by `test/unit/data-lifecycle-inventory.test.ts`.
- `ReferenceDataLedger` (new model, T71.2): `personal-data.ts` none, `scoped-tables.ts` global, `retention/policy.ts` retained.
- `ModuleContributions` (T71.2): `Record<string, never>` → `{ referenceData? }`; `buildModuleRegistry` now validates reference data.
- The kernel's `contributes.referenceData` (T71.3): 0 → **18** definitions.
- `test/unit/organization-create-sites.test.ts` `DELIBERATELY_ROOT`: {} → the placeholder assets (T71.3).
- `test/helpers/shipped-settings.ts` (new, T71.3): every shipped setting, from the definitions' rows; three guards read it instead of the seed's source.
- `test/helpers/reference-parity.ts` (new, T71.3): the kernel's tables as data, and `differences`.
- The modules' `contributes.referenceData` (T71.4): commerce 0 → **18**, content 0 → 1, engagement 0 → 1.
- `ReferenceStore.afterCommit` (new, T71.4): the roles store busts changed roles' holders after the commit.
- `test/endpoint/_meta/role-writes.test.ts` `WRITERS`: + `src/services/authz/reference-data.ts`; `WRITES_WITHOUT_BUST`: + its `reconcileGrants` (T71.4).
- `test/endpoint/_meta/history-writes.test.ts` capturing writers: + `src/services/authz/reference-data.ts` (T71.4).
- `test/endpoint/_meta/reorder-sites.test.ts` `NOT_A_REORDER`: + the layout presets' `presetRows`, the stock reasons' `rows` (T71.4).
- `test/endpoint/_meta/organization-scope-reads.test.ts`: path keys (new); `DELIBERATELY_UNSCOPED` + the stock locations' `rows` (T71.4).
- `test/endpoint/_meta/role-lookups.test.ts` `LEVEL_NOT_NEEDED`: + `bustChangedRoles` (T71.4).
- `test/endpoint/_meta/stored-authz-strings.test.ts`: the shipped workflows are read from `src/` (T71.4).
- `test/unit/organization-create-sites.test.ts` `DELIBERATELY_ROOT`: + the starting costing policy (T71.4).
- `test/helpers/shipped-settings.ts`: the `settingSpecs()` union removed (T71.4); every key comes from a definition, 93.
- `InstanceBootstrap` (new model, T71.6): `personal-data.ts` personal (detach, no export), `scoped-tables.ts` global, `retention/policy.ts` retained.
- `test/endpoint/_meta/role-lookups.test.ts` `NO_ACTOR` (new, T71.6): bootstrap's two grant writes, with the transitive-import check.
- `test/endpoint/_meta/role-writes.test.ts` `WRITERS` and `WRITES_WITHOUT_BUST`: + `src/data/bootstrap/bootstrap.ts` and its `grantSystemRoles` (T71.6).
- `test/endpoint/_meta/history-writes.test.ts` capturing writers: + `src/data/bootstrap/bootstrap.ts` (T71.6).
- `test/endpoint/_meta/claim-sites.test.ts` `DECLARED`: + bootstrap's `ensureAccount` `user.update`, row-lock (T71.6).
- `test/endpoint/_meta/grant-expiry-reads.test.ts` `DELIBERATELY_UNFILTERED`: + bootstrap's `grantSystemRoles` (T71.6).
- `src/recipes/recipe.schema.json` (new, T71.7): schema 1, fifteen kinds; held to `types.ts` and to the database's enums by `test/unit/recipe-schema.test.ts`.
- `RecipeApplication`, `RecipeRecord` (new models, T71.8): `personal-data.ts` none, `scoped-tables.ts` global, `retention/policy.ts` retained.
- `AuditAction` (T71.8): + `recipe.applied`, `recipe.failed`, `recipe.removed`; `AuditTargetType` + `recipe_application`.
- `test/endpoint/_meta/role-lookups.test.ts` `NO_ACTOR` (T71.8): the reachability rule's install tooling is `src/data/` and `src/recipes/`.
- `test/endpoint/_meta/claim-sites.test.ts` `DECLARED`: + the engine's two `recipeApplication.update`s, under the advisory lock (T71.8).
- `test/endpoint/_meta/history-writes.test.ts` capturing writers: + `src/repositories/content/entry-purge.repository.ts` (T71.8).
- `test/endpoint/_meta/organization-scope-reads.test.ts` `DELIBERATELY_UNSCOPED`: + five instance-wide questions: two collision checks, two type-dependent counts, the purge's blockers (T71.8).
- `test/unit/setting-reader-overlay.test.ts` `EXEMPT`: + the recipe's setting handler and its records (T71.8), which write and restore the instance row.
- `test/endpoint/_meta/error-reach.ts`: comments blanked before functions are sliced (T71.8).
- `test/endpoint/_meta/thrown-status-declarations.test.ts` `EXEMPT`: − `DELETE /:id/documents/:docId 409` (T71.8), which comment text alone produced.
- `ModuleContributions` (T71.9): + `recipes`; the kernel ships `demo-users`, content `corporate-site` and `showcase`, commerce `shop`.
- `src/recipes/recipe.schema.json` (T71.9): fifteen → **seventeen** kinds (`specForm`, `ugcPost`), `when` on a step, `specs` on an entry; the schema test pins `UgcKind`, and the spec key types as the database's minus `GROUP`.
- `test/fixtures/recipes/every-kind.recipe.json` (T71.9): 21 → 23 steps, and a test that it holds every kind.
- `test/helpers/source-layers.ts` `MODULE_FOLDERS` (new, T71.9): `recipes`, held to `*.recipe.json` by `source-layers.test.ts`.
- `test/endpoint/_meta/organization-scope-parent-reads.test.ts` `DELIBERATELY_UNNARROWED`: + the recipe records' `dependents`, a referential count (T71.9).
- `test/helpers/table-fingerprint.ts`, `test/helpers/recipe-parity.ts` (new, T71.9): the whole-database hash, and the AC5/AC6 contract every recipe's test uses.
- `package.json` (T71.10): + `data:install`, `data:upgrade`; `prisma:seed` and Prisma's seed hook run the dev profile.
- `test/integration/demo-instance.test.ts` `EXPECTED_EMPTY` (T71.10): − `/admin/audit-logs/`, which holds the install's `recipe.applied` entries.
- `corporate-site` (T71.10): 71 → **80** steps, the brand settings D-003 gives it.
- `test/helpers/reference.ts` (new, T71.11): `syncReference(...definitions)`, a test's reference data through the sync's own engine.
- `src/data/reference/apply.ts` (new, T71.11): `applyReferenceData`, `installedContext`, `assertSynced`; `sync.ts` re-exports them.
- `test/integration/reset-leaves-no-rows.test.ts` `INVARIANT_ROWS` (T71.11): + `reference_data_ledger`, derived.
- `test/harness/db-reset-plan.test.ts` (T71.11): + `reference_data_ledger` among the tables a reset leaves holding rows.
- `vitest.config.ts` (T71.11): + `execArgv: ["--expose-gc"]`.
- `test/fixtures/reference-data/{kernel,modules}.json` (new, T71.11): the pins of what the sync writes; `-u` regenerates them, and the diff is the review.
- `test/helpers/reference-parity.ts` (T71.11): + `pinText` (sorted keys, the geography as a count and a digest, secret fields redacted).
- `test/unit/data-lifecycle-inventory.test.ts` (T71.11): `FROZEN_SEED_STEPS` = **49**; appendix A no longer derived from the seed.
- `test/integration/seed-divisions.test.ts` → `installed-divisions.test.ts` (T71.11), 14 cases on the sync.
- `.prettierignore` (T71.11): + the two pins.
- `test/fixtures/{shipping,tax,catalog,cases,relations}.ts` (new, T71.11): the named fixtures.
- `tsconfig.seed.json` (T71.12): **removed**; `typecheck` runs three configs, and `tsconfig.scripts.json` includes `prisma/factories/**/*.ts`.
- `scripts/test-impacted.ts` `ALWAYS_FULL` (T71.12): − `^prisma/seed`.
- `eslint.config.js` (T71.12): − the two seed globs, + `prisma/factories/**/*.ts`.
- `test/contract/data-lifecycle-page.test.ts`, `test/fixtures/recipes/events.recipe.json` (new, T71.12): the page, followed once and kept.
- `test/integration/dummy-generator.test.ts` (T71.12): + five generated and two real orders.
- `ERROR_CODES` (IDEA-71.1): + `PASSWORD_CHANGE_REQUIRED` (403, `PasswordChangeRequiredError`).
- `users.password_change_required` (IDEA-71.1, migration `20260928150000_password_change_required`).
- `test/integration/docs.test.ts` (IDEA-71.1): + every cookie-secured `/admin` operation declares 403.
- `test/endpoint/_meta/cross-cutting.ts` (IDEA-71.1): + `admin/initial-password.test.ts`.
- `src/modules/contributions.ts` `SLOT_CATALOGUE` (new, T72.1): 24 slots, 3 open (`referenceData`, `recipes`, `preferences`) and 21 planned.
- `ModuleContributions` (T72.1): now `Contributions`; + `preferences`, and a manifest may fill only an open slot.
- `src/lib/request-context.ts` (T72.1): + `installedComposition`, the sixth field.
- `preferenceDefinitions` (T72.1): an array → a function over the composition.
- `docs/extension-points.md` (new, T72.1): generated by `gen:extension-points`.
- `SLOT_CATALOGUE` (T72.2): 3 → **11** open slots, 13 planned.
- `SlotSpec` (T72.2): + `check` (a rule over the composed list) and `validate(entry, composed)` (a lookup of an earlier slot).
- `src/modules/composed.ts` (T72.2): + `composedDerived`, `composedMap`; every open registry reads its slot through them.
- `src/modules/{kernel,content,commerce,engagement}/back-office.ts` (new, T72.2): each unit's back office.
- `ALL_SEARCH_PROVIDERS`, `ALL_BULK_ACTIONS`, `ALL_WIDGETS`, `ALL_REPORTS`, `ALL_EXPORTERS`, `ALL_IMPORTERS` (T72.2): every entry the core has, held to the manifests by `back-office-slots.test.ts`.
- `dashboardWidgets` (the array) removed (T72.2).
- `dashboardResponseSchema` (T72.2): + `unavailable`, required.
- `SLOT_CATALOGUE` (T72.3): 11 → **19** open slots, 5 planned.
- `ModuleLifecycle` (T72.3): + `verify(composition)`, run by the server (`verifyStoredData`) and the worker before anything starts.
- `src/modules/{kernel,content,commerce,engagement}/domain.ts` (new, T72.3): each unit's domain entries.
- `notificationEvents`, `fieldTypes` (the arrays) removed (T72.3): `allNotificationEvents()`, `everyNotificationEvent()`, `allFieldTypes()`.
- `ALL_NOTIFICATION_EVENTS`, `ALL_CONTRIBUTORS`, `ALL_FILTERS`, `orderEffects`, `claimEffects`, `reminderScanners` (T72.3): every entry the core has, held to the manifests by `domain-slots.test.ts`.
- `resourceFieldMetadataSchema` (T72.3): + `unavailable`, always emitted.
- `SyncReport` (T72.3): + `kept`, per disabled module.
- `field.type_unavailable` (T72.3): a new i18n key, en and fa.
- `SLOT_CATALOGUE` (T72.4): 19 → **26** open slots, 4 planned (the `providers` row became seven).
- `src/modules/{kernel,commerce}/providers.ts` (new, T72.4): each unit's providers.
- `register*` removed from seven registries (T72.4): `addTest*`/`removeTest*` in their place; `resetOrderEffectsForTest`, `resetClaimEffectsForTest`, `SHIPPING_GATE_TYPES`, `SHIPPING_RATE_TYPES` removed.
- `composedDerived`/`composedMap` (T72.4): `all` may be a function (`CoreEntries`), read on first use.
- `createEffectRegistry` (T72.4): takes its list; no `define`, no `resetForTest`.
- `src/services/notifications/reminders/registry.ts` (new, T72.4): the scanner lookups, out of `define.ts`.
- `test/endpoint/_meta/redemption-caps.test.ts` (T72.4): splits on `couponRule(`.
- `test/endpoint/_meta/stored-authz-strings.test.ts` (T72.4): the `workflow-admin.service.ts` pin 352 → 351.
- `SLOT_CATALOGUE` (T72.5): 26 → **27** open slots, 3 planned (`capabilities` opened).
- `src/services/authz/capability-registry.ts` (new, T72.5): `defineCapability`, `capabilitiesNamed`, composed/known/kept.
- `src/services/authz/guard-reach.ts` (new, T72.5): the boot's reachability check.
- `Capability` (T72.5): unchanged; + `ModuleCapability` (branded), `AnyCapability`; `CapabilitySet` is over `AnyCapability`.
- `SystemRoleKey` (T72.5): the five keys, as a type.
- `requireCapability(capability, endpoint?)` (T72.5): + `endpoint`, recorded for the boot check.
- `GET /admin/roles/capabilities` (new, T72.5); `ROUTES_BY_PREFIX` `/admin` 32 → 33; `ROUTES_BY_MODULE` kernel 304 → 305.
- `list-pagination-contract.test.ts` EXEMPT (T72.5): + `capabilityCatalogueResponseSchema`.
- `migration-conventions.test.ts` (T72.5): + `GRANTS_BEFORE_REFERENCE_DATA`, the fifteen grant migrations, frozen.
- `field-metadata-endpoints.test.ts` `FIELD_KEYS` (T72.3, `74d69e36`): + `unavailable`.
- `SLOT_CATALOGUE` (T72.6): 27 → **29** open slots, 1 planned (`locales` and `messages` opened).
- `src/i18n/catalogue.ts` (new, T72.6): `defineCatalogue`, `buildCatalogueTable` (the namespace rule), `catalogueParity`, `describeParityGaps`.
- `src/i18n/locales-directory.ts`, `src/modules/locales-unit.ts` (new, T72.6): `readLocalesDirectory`, `unitsWithLocalesDirectory`, `directoryUnits`.
- `KNOWN_LOCALES`, `KNOWN_LOCALE_CODES` removed (T72.6): `knownLocales()`, `knownLocaleCodes()`, `defineLocale`, `KERNEL_LOCALES`, `addLocaleForTests`.
- `enCatalog`, `faCatalog` and the two per-locale indexes removed (T72.6): `FIRST_PARTY_CATALOGUES`, `firstPartyMessages(locale)`, a `messages/index.ts` per unit.
- `buildApp`, `startWorker`, `syncReferenceData` (T72.6): + `localesDir`, default `QUARKINO_LOCALES_DIR`; env schema + the variable.
- `package.json` (T72.6): + `locales:check`; `gate-definition.test.ts` + `OPERATOR_CHECKS`.
- `test/helpers/source-layers.ts` `MODULE_FOLDERS` (T72.6): + `messages`.
- `test/endpoint/_meta/org-scope-predicates.ts` (T72.6): + `isCatalogueFile`, used by the three catalogue-reading rules.
- The default-locale settings' SELECT options (T72.6): every known locale, not a literal.
- `SLOT_CATALOGUE` (T72.7): 29 → **30** open slots, 0 planned (`models` opened).
- `src/data/models/{classify,define,first-party,govern}.ts` (new, T72.7): `defineModel`, `FIRST_PARTY_MODELS`, `governed`, `assertModelsGoverned`, `registryGaps`, `moduleOwnerOf`.
- `src/modules/{content,commerce,engagement}/models.ts` (new, T72.7): 41, 77 and 14 declarations; the kernel's 87 stay as `KERNEL_TABLE_SCOPE`, `KERNEL_PERSONAL_DATA`, `KERNEL_RETENTION_POLICY`, `KERNEL_SECTION_OF` (exported) and the kernel's purge jobs and tracked models.
- `TrackedType` (T72.7): `keyof typeof TRACKED_MODELS` → `HistoryTargetTypeValue`, with a load-time check that the vocabulary and the registry name the same eight.
- `PURGE_JOBS` (T72.7): the kernel's jobs, then the modules', in `first-party.ts` order.
- `modelOwner(model)` (new, T72.7, `scoped-tables.ts`).
- `RetentionDryRunRow`, `RetentionReportRow` and both response schemas (T72.7): + `owner`, required.
- `test/helpers/leakage/` (new, T72.7): `kit.ts` (`factoryGaps`, `allFactories`, `LeakageParents`) and one kit per unit; the matrix's `FACTORY` literal and its `ctx` parents map removed.
- `test/fixtures/modules/sample/{models,leakage}.ts` (new, T72.7): `SampleProbe` and its kit.
- `test/endpoint/_meta/stored-authz-strings.test.ts` `NOT_A_GATE` (T72.7): `history/registry.ts:295` → `:186`.
- `test/helpers/registry-expect.ts` (new, T72.8): `expectRegistry`, `registryProblems`.
- `test/endpoint/_meta/registry-pins.{ts,test.ts}` (new, T72.8): `registryModules`, `registryPins`; `DELIBERATE` = {}.
- Pins removed (T72.8): notification events 120, field types 19, coupon rule types 22; the field surfaces' sizes are members.
- `ScheduleEntry` (T72.9): + `feature` | `alwaysRuns`, exactly one; 6 of 18 schedules name a feature.
- `NotificationEventDefinition.feature` (T72.9): 18 events by string, 5 UGC events by `kind`.
- `CHANNEL_KIND_FEATURE` (new, T72.9, `channels/kinds.ts`): `sms` → `sms_notifications`, `push` → `web_push_notifications`.
- `TestBlockedBy` and `testResultSchema.blockedBy` (T72.9): + `feature_off`, `kill_switch`.
- `test/endpoint/_meta/feature-gates.{ts,test.ts}` (new, T72.9): `GATE_CALLS` = 4 calls; every optional feature read.
- `CROSS_CUTTING` (T72.9): + `account-security/two-factor-feature.test.ts`.
- `test/helpers/features.ts` (new, T72.9): `setFeature`, which the wallet fixture now re-exports.
- `SlotInfo` (T72.10): + `fromOutside`; `docs/extension-points.md` + the _From outside_ column.
- `test/fixtures/modules/sample/contributions.ts` (new, T72.10): one entry in each of the 29 slots an outside module may fill.
- `test/contract/modules.test.ts` (T72.10): the sample's routes 2 → 4 (`/sample/probes/{id}`, `/admin/sample/probes`).
- `expectRegistry` (T72.10): the owners it accepts default to the composition in force.
- `test/helpers/table-fingerprint.ts` (after the M72 gate): `REBUILT_ON_A_TIMER` = { `sitemap_shards` }, left out of every digest.
- `ScheduleEntry` (#1278): commerce + `waitlist-sweep` on `reservation-release`, feature `catalog`; 7 of 19 schedules name a feature.
- `test/endpoint/_meta/organization-scope-reads.test.ts` (#1278): `DELIBERATELY_UNSCOPED` + `waitlist.ts → unitOfProduct`; `ensureImplicitUnit`'s callers + `effects.ts`.
- `test/endpoint/_meta/organization-scope-parent-reads.test.ts` (#1278): − `runWaitlistSweep`, which now reads through the unit.
- `test/endpoint/_meta/entry-template-publish.test.ts` `CLASSIFIED` (#1278): + `waitlist.ts → unitOfProduct`, a read.
- `test/contract/boot-cost.test.ts` (#1279): `ROUTES_BY_PREFIX` `/admin/commerce` 10 → 13; `ROUTES_BY_MODULE` commerce 224 → 227.
- `test/endpoint/_meta/permission-census.test.ts` `COLLAPSED` (#1279): + `subscriptions`.
- `scripts/endpoint-inventory/bundle-map.ts` (#1279): + T30.204 (3 endpoints, under the floor, justified in `bundle-map.test.ts`); issue #1290.
- `AuditAction` / `AuditTargetType` (#1280): + `product_unit.thresholds` / `product_unit`.
- `test/contract/boot-cost.test.ts` (#1280): `/admin/inventory` 6 → 8; commerce 227 → 229.
- `test/endpoint/_meta/list-pagination-contract.test.ts` `EXEMPT` (#1280): + `adminUnitListResponseSchema`.
- `scripts/endpoint-inventory/bundle-map.ts` (#1280): T30.82 excludes the unit prefixes; + T30.205 (issue #1291).
- `scripts/neutrality/policy.ts` `DENYLIST` (#1286): + `demo-attribute`.
- `test/endpoint/_meta/list-pagination-contract.test.ts` `EXEMPT` (#1286): + `facetsResponseSchema`.
- The catalogue's registry filters (#1286): 12 → 9 (− the four named fields, + `attribute`); registry facets 6 → 2 (`brand`, `availability`), the rest read from the product type.
- `catalog-facets-cache.ts` (#1286): `facets:v1:` → `facets:v2:`, and the locale in the key.
- `prisma/migrations/20260929100000_entry_price_uniqueness` (#1294): the price table's two unique indexes become one, `NULLS NOT DISTINCT`.
- `test/endpoint/_meta/organization-scope-reads.test.ts`: + `prices.import.ts → unitOfProduct` (#1292); `waitlist.ts → joinWaitlist` → `publishedUnit` (#1278); `ensureImplicitUnit` callers + `unit-admin.service.ts` (#1280).
- `test/endpoint/_meta/entry-template-publish.test.ts` `CLASSIFIED`: `waitlist.ts → unitOfProduct` → `publishedProductWhere` (#1278).
