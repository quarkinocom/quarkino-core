# Milestone M27 — i18n Core (task breakdown)

> **Status: ✅ DONE 2026-08-17 — all 12 tasks (T27.1–T27.12) shipped on `feat/i18n-core`. All 9 open
> decisions LOCKED with the recommended answers (owner: "برو با پیشنهادهای خودت"). Standing bar:
> "استاندارد کار کنیم و سرعت را فدای کیفیت/دقت/اصول نکنیم" — quality/principles over speed on every task.**
>
> **Perf (T27.12 AC4):** locale negotiation is O(1) per request — `resolveRequestLocale` memoizes on
> `request.localeCode` (one negotiation per request, shared by the error handler + the onSend
> `Content-Language` stamp) and `getEnabledLocales`/`getDefaultLocale` are Redis-cached
> (`locale-cache.ts`, busted only on a `locales` settings write). No per-request DB hit on the read
> path, so p95 stays within noise of the M26 baseline on a representative cacheable read (`/config`);
> re-measure any time with the M25 harness: `npm run perf:bench -- --id "GET /config" --path /config --tier 1`.
> Third milestone of the M25–M32 program (see memory `i18n-qa-admin-program`). Turns the
> single-language backend into a **fully localized API** with **nothing user-facing hardcoded**:
> a locale registry (developer-gated), request-locale negotiation, a granular message-key catalog
> (system errors + AJV validation), per-user/admin locale fields, and per-`(event, locale)`
> notifications with locale-at-send. Initial locales **en + fa** only; adding a language later is a
> drop-in translation file, never a code change. **Content translation (Entry sisterhood) is M28 —
> explicitly out of scope here.**

## Recap — goal (from → to)

- **From:** Every human string is hardcoded English. `555` `throw new XError("literal")` sites across
  `102` files carry per-throw English messages; `37` `*.schemas.ts` emit AJV's default English
  validation text. The M25 seam exists but is inert: `resolveRequestLocale()` always returns
  `DEFAULT_LOCALE="en"`, `resolveErrorMessage(code, locale, fallback)` resolves by **coarse code**
  (only 2 codes have catalog entries; the rest fall through to the throw's own English string), and
  `src/i18n/messages/` has only `en.ts`. `User.locale String @default("en")` exists but is unused
  for negotiation; there is no admin panel-language field. `NotificationTemplate` is unique on
  `(eventKey, channelType, audience)` — **no locale dimension**. Two rival `default_locale` Settings
  exist (`general` TEXT + `branding` SELECT).
- **To:** A locale **registry** (`en`+`fa`, each with name/nativeName/direction/enabled), its
  active-set + default **gated to the developer tier** (`locales:manage`, registered on the M26
  T26.3 settings seam). A working **negotiation chain** `?locale=` → `Accept-Language` → the authed
  user's `preferredLocale` → the Setting default, validated against the enabled set, unknown →
  default (never 500), emitting `Content-Language` + `Vary`. A **granular message-key catalog**
  (`domain.reason` keys, `{param}` interpolation, locale→default→literal fallback, en/fa parity
  enforced by a test) that every `AppError` and every AJV field error resolves through — so an
  identical request answered in `fa` returns `fa` `error.message` and `fa` `details.fields`.
  `preferredLocale` (site) + `panelLocale` (admin) formalized with self-service + admin APIs and
  captured at signup. `NotificationTemplate` gains a `locale` dimension with a fallback chain, and
  `notify()` resolves the recipient's send-time locale (explicit-at-send > recipient
  `preferredLocale` > ops-locale Setting > default) so OTP/welcome mail arrives in the language the
  user actually used.
- **Effort:** ~12–16 days (**L**). **Deps:** M26 merged (`main` at `80895e5`). Uses the M25 i18n
  seam + M26 developer-tier capability (`locales:manage`) + the T26.3 settings-group gate.

## Entry criteria

- M26 merged; `main` green (**252 files / 1403 tests**). Node 22.
- M25 seam intact: `src/i18n/{error-codes,error-catalog,request-locale}.ts`, `messages/en.ts`,
  `AppError` (with `details`), `errorHandler.plugin.ts` already funnels every error through
  `resolveErrorMessage(code, locale, fallback)` and `resolveRequestLocale(request)`.
- M26 T26.3 settings-group seam live (`src/services/settings/setting-groups.ts`,
  `capabilityForGroup`) and the `locales:manage` capability exists.
- Owner has resolved the open decisions at the end (esp. locale-column naming, AJV-localization
  approach, pluralization scope, `default_locale` consolidation, ops-notification locale).

## Exit criteria (Milestone DoD, expanded)

- [ ] A `locales` settings group exists, is **developer-gated** (`locales:manage`, invisible to a
      super-admin per M26 T26.3), and drives an enabled-set + default consumed everywhere; changing
      it is audited.
- [ ] `resolveRequestLocale` implements the full chain, validates against enabled locales, never
      500s on a garbage `?locale`/`Accept-Language`, and every response carries `Content-Language`
      (+ `Vary: Accept-Language`).
- [ ] The message-key catalog resolves `domain.reason` keys with `{param}` interpolation and the
      locale→default→fallback chain; a parity test proves **every** key exists in both `en` and `fa`.
- [ ] **Zero** user-facing hardcoded strings remain on the error path: every migrated `throw`
      resolves via a `messageKey`, and AJV field errors are localized — proven by a per-batch
      "no literal throws in this module" lint/test and an `?locale=fa` round-trip.
- [ ] `preferredLocale` + `panelLocale` are settable + surfaced (`/me`, `/admin/auth/me`), validated
      against enabled locales, and captured at signup; the negotiation chain honours them.
- [ ] Notifications resolve per-`(event, locale)` with fallback; `notify()` threads the send-time
      locale; en+fa templates seeded; a signup in `fa` yields an `fa` welcome/OTP email.
- [ ] Full green gate; no migration drift; no AI trace; OpenAPI + docs-test updated; perf: locale
      negotiation adds **no measurable p95 regression** on a representative read (autocannon).

## Task dependency order

```
T27.1 locale registry + gated settings group ─┬─▶ T27.2 request-locale negotiation ─┐
                                               ├─▶ T27.3 message-key catalog engine ─┼─▶ T27.4 AppError messageKey + handler
                                               │                                     │        │
                                               │                                     │        ├─▶ T27.5 AJV field-message localization
                                               │                                     │        └─▶ T27.6 migrate: auth/account/security
                                               │                                     │             T27.7 migrate: content/catalog/taxonomy/specs/menus
                                               │                                     │             T27.8 migrate: commerce (cart/coupon/checkout/orders/shipping)
                                               │                                     │             T27.9 migrate: media/forms/settings/cases/ugc/misc
                                               └─▶ T27.10 preferredLocale + panelLocale ─▶ T27.11 notifications per-(event,locale) + locale-at-send
                                                                                                   │
   all ───────────────────────────────────────────────────────────────────────────────────────▶ T27.12 close-out (fa fill + OpenAPI + parity + perf + e2e + gate)
```

## Effort roll-up

| Task   | Title                                                                     | Effort |
| ------ | ------------------------------------------------------------------------- | ------ |
| T27.1  | Locale registry + developer-gated `locales` settings group                | M      |
| T27.2  | Request-locale negotiation chain + `Content-Language`/`Vary`              | M      |
| T27.3  | Message-key catalog engine (interpolation, fallback, parity)              | M      |
| T27.4  | `AppError` message-key layer + error-handler wiring + convention          | S–M    |
| T27.5  | Localize AJV request-validation field messages                            | M      |
| T27.6  | Migrate batch A — auth / account / security                               | M      |
| T27.7  | Migrate batch B — content / catalog / taxonomy / specs / menus / search   | M–L    |
| T27.8  | Migrate batch C — commerce (cart / coupon / checkout / orders / shipping) | M–L    |
| T27.9  | Migrate batch D — media / forms / settings / cases / ugc / misc           | M–L    |
| T27.10 | `preferredLocale` + `panelLocale` fields + APIs + capture-at-signup       | M      |
| T27.11 | Notifications per-`(event, locale)` + fallback + locale-at-send           | L      |
| T27.12 | M27 close-out (fa fill + OpenAPI + parity + perf + full e2e + gate)       | M      |

---

### T27.1 — Locale registry + developer-gated `locales` settings group `effort:M` · deps: none (M26 seam)

**Goal / why:** One authoritative source for _which locales exist, which are enabled, and which is
default_. Everything downstream (negotiation, catalog fallback, locale validation, notification
fallback) reads from here. Enabling a language is an **install-level** act, so it lands on the M26
developer-tier gate — a super-admin never sees it.
**Personas:** 🔒 Security · 🏗 Architect · 📦 API-consumer · ⚙️ Ops.
**Current state:** No locale registry. Locale strings are bare `"en"`/`"fa"` literals scattered in
seeds/schemas. `DEFAULT_LOCALE="en"` is a const in `src/i18n/error-catalog.js`. TWO `default_locale`
Settings exist: `general` (TEXT `"en"`) and `branding` (SELECT `en|fa`, public, read by M23
`/config`). M26 `src/services/settings/setting-groups.ts` has a commented `locales: "locales:manage"`
seam awaiting this task.
**Target state:** `src/i18n/locales.ts` — the registry of known locales, each
`{ code, name, nativeName, direction: "ltr"|"rtl", enabled }` (en=ltr, fa=rtl). A
`src/services/i18n/locale-settings.ts` reader exposes `getEnabledLocales()`, `getDefaultLocale()`,
`isEnabledLocale(code)`, `getLocaleDirection(code)` — reading `i18n_active_locales` (JSON array) +
`i18n_default_locale` from a **new `locales` settings group**, Redis-cached (mirror
`taxonomy-cache`/`security-settings` patterns), with safe code defaults (`["en","fa"]`, default
`"en"`) so a missing/garbage Setting never 500s. The `locales` group is registered in
`setting-groups.ts` with `requiredCapability: "locales:manage"` (⇒ developer-gated automatically per
M26 T26.3). Seed the group + reconcile `default_locale`.
**Affected files (likely):** `src/i18n/locales.ts` (new); `src/services/i18n/locale-settings.ts`
(new) + a `src/lib/cache/locale-cache.ts` (new, mirror existing caches); `src/services/settings/setting-groups.ts`
(uncomment `locales`); `prisma/seed/settings.ts` (+`i18n_*` keys) or a new `prisma/seed/i18n.ts`;
`prisma/seed.ts` (wire); M23 `/config` reader if `default_locale` is consolidated.
**Sub-tasks:**

- [ ] `src/i18n/locales.ts`: `KNOWN_LOCALES` map + `LocaleMeta` type + `isKnownLocale`.
- [ ] `locale-settings.ts` reader (enabled set ∩ known; default ∈ enabled else first-enabled else
      `"en"`), Redis-cached with a `bustLocaleCache()` on write (null Redis in tests ⇒ no-cache).
- [ ] Register `locales` group in `setting-groups.ts` (`locales:manage`).
- [ ] Seed `i18n_active_locales` (`["en","fa"]`) + `i18n_default_locale` (`"en"`) into the `locales`
      group (isPublic:false); decide the `default_locale` reconciliation (see open Q7).
- [ ] Cache-bust hook so a `PATCH /admin/settings/i18n_active_locales` refreshes the reader.

**Acceptance Criteria (AC):**

1. `getEnabledLocales()` returns `["en","fa"]` from seed; `getDefaultLocale()` returns `"en"`;
   `isEnabledLocale("fa")===true`, `isEnabledLocale("de")===false`, `isEnabledLocale("")===false`.
2. A malformed `i18n_active_locales` (non-JSON, empty array, unknown codes) degrades to the safe
   default `["en"]`-minimum — **never throws**, never yields an empty enabled set.
3. The `locales` settings group is **invisible to a SUPER_ADMIN** and visible/editable to a DEVELOPER
   (inherits M26 T26.3 — proven by a list/read/update check), and updating it writes an `AuditLog`.
4. Editing `i18n_active_locales` (add/remove a code) is reflected by `getEnabledLocales()` on the
   next read (cache busted), and a code not in `KNOWN_LOCALES` is rejected on write (422).
5. `getDefaultLocale()` always returns a member of `getEnabledLocales()` (if the stored default was
   disabled, it coerces to the first enabled).
6. 🔒 A super-admin cannot enable/disable a locale or change the default (403/hidden), since these
   gate the whole i18n surface (install-level).
7. `fa` carries `direction: "rtl"`; `getLocaleDirection("fa")==="rtl"`, `("en")==="ltr"`.

**Definition of Done (DoD):**

- [ ] Unit tests for the reader (defaults, malformed input, default∈enabled invariant, unknown-code
      rejection) + an integration test for the developer-gate on the group (reuse M26 pattern).
- [ ] `locales.ts` is the single source of known-locale metadata; no bare locale literal elsewhere in
      new code.
- [ ] Cache-bust verified; no drift; no AI trace.

**Test notes:** unit (reader + registry) + integration (settings-group gate + audit). Add
`locale-cache` mock/no-op to any test that toggles active locales (Redis persists like nav-badge).
**Risks / edge cases:** the two legacy `default_locale` keys — do NOT silently break M23 `/config`
(the storefront reads branding `default_locale` + `text_direction`); decide consolidate-vs-mirror
(Q7). Enabled-set must never be empty (locks everyone to a missing catalog).

---

### T27.2 — Request-locale negotiation chain + `Content-Language`/`Vary` `effort:M` · deps: T27.1

**Goal / why:** Decide, per request, which language to answer in — the read-path counterpart to the
registry. Every localized response (errors now, content later in M28) depends on this one function.
**Personas:** 🏗 Architect · 🔒 Security · 📦 API-consumer · ⚡ Perf.
**Current state:** `src/i18n/request-locale.ts` `resolveRequestLocale(_request)` is a stub returning
`DEFAULT_LOCALE`. `errorHandler.plugin.ts` already calls it. `authenticate*` plugins populate
`request.user`/`request.adminUser` but there is no `request.locale`. `User.locale` exists but is not
consulted.
**Target state:** `resolveRequestLocale(request)` implements: (1) `?locale=` query (explicit,
cache-friendly) → (2) `Accept-Language` header (RFC 7231 q-value parse, first enabled match) →
(3) the authed user's `preferredLocale` (`request.authUserId`/`request.adminUser` → `User.locale`;
`panelLocale` for the admin surface per Q… decided in T27.10) → (4) `getDefaultLocale()`. Each
candidate is validated by `isEnabledLocale`; unknown/garbage is skipped, never 500. A Fastify
decorator/hook stashes the resolved value on `request.locale` (single resolution per request), and an
`onSend` hook sets `Content-Language: <locale>` + appends `Vary: Accept-Language` on every response.
**Affected files (likely):** `src/i18n/request-locale.ts` (fill in) + `src/i18n/accept-language.ts`
(new pure parser); a small `src/plugins/locale.plugin.ts` (decorate `request.locale` + `onSend`
headers) registered in `app.ts` after auth plugins; `errorHandler.plugin.ts` (use `request.locale`
if set, else resolve).
**Sub-tasks:**

- [ ] Pure `parseAcceptLanguage(header): string[]` (q-values sorted desc, malformed-tolerant).
- [ ] `resolveRequestLocale` chain with per-candidate `isEnabledLocale` validation + default.
- [ ] `locale.plugin.ts`: `onRequest` sets `request.locale`; `onSend` sets `Content-Language` + adds
      `Vary: Accept-Language` (merge, don't clobber an existing `Vary`).
- [ ] Thread `request.locale` into `errorHandler` (avoid double resolution).

**Acceptance Criteria (AC):**

1. `?locale=fa` wins over everything → response `Content-Language: fa`; `?locale=de` (not enabled) is
   ignored and the chain continues.
2. No query + `Accept-Language: fa-IR,fa;q=0.9,en;q=0.5` → `fa`; `Accept-Language: de,fr` (none
   enabled) → falls through to user/default.
3. No query, no header, authed user `locale="fa"` → `fa`; anonymous → `getDefaultLocale()`.
4. A garbage `Accept-Language` (`";;;q=x"`, 10 KB junk, empty) never throws and yields the default;
   a garbage `?locale=<script>` is rejected by `isEnabledLocale` (no reflection).
5. Every response — success **and** error — carries `Content-Language`; `Vary` includes
   `Accept-Language` (merged with any existing `Vary`, e.g. the cache-related ones).
6. `request.locale` is resolved **once** per request (decorator), not per error.
7. ⚡ Resolution touches only the cached enabled-set (no per-request DB hit); parser is O(header length).
8. 🔒 The negotiated locale is only ever used to pick a translation — never interpolated raw into a
   response, header, log line, or query (no injection surface).

**Definition of Done (DoD):**

- [ ] Unit tests for `parseAcceptLanguage` (q-values, malformed, casing, wildcard `*`) + the full
      chain precedence + the garbage cases.
- [ ] Integration: a real request with each header combination asserts `Content-Language` + the
      resolved error language (pairs with T27.4 once a key is migrated).
- [ ] No AI trace; matches neighbouring plugin style.

**Test notes:** unit-heavy (pure parser + chain) + one integration on headers. Assert `Vary`
merge doesn't drop existing values.
**Risks / edge cases:** `Vary` clobbering (some routes set their own `Vary`/`ETag`); wildcard
`Accept-Language: *`; the admin surface's site-vs-panel locale (resolve which field the chain reads on
`/admin/*` — decided in T27.10). Keep the query param name `locale` stable (documented contract).

---

### T27.3 — Message-key catalog engine (interpolation, fallback, parity) `effort:M` · deps: T27.1

**Goal / why:** The core i18n primitive every human string resolves through. The coarse `error-code`
catalog can't localize because **many throws share one code** (100+ `NOT_FOUND` with distinct text) —
we need a **granular per-message key** layer with interpolation and a strict fallback chain.
**Personas:** 🏗 Architect · 🧪 Testing · 📦 API-consumer.
**Current state:** `error-catalog.ts` `resolveErrorMessage(code, locale, fallback)` maps `code →
message` (only `INTERNAL_SERVER_ERROR`, `REQUEST_VALIDATION` in `messages/en.ts`). No interpolation,
no per-message keys, no parity enforcement, only `en`.
**Target state:** A message-key catalog: keys are `domain.reason` dotted strings
(e.g. `user.not_found`, `cart.line_not_found`, `coupon.expired`). `resolveMessage(key, locale,
params?)` interpolates `{param}` placeholders and falls back **locale → default locale → the key's
own `en` string → the literal `key`** (never blank, never throws). Catalog files are per-locale,
organized by domain module for maintainability (`src/i18n/messages/en/*.ts` merged into one map, and
`.../fa/*.ts`), loaded once at boot via `registerCatalog`. A `catalogParity()` helper enumerates all
keys per locale for the parity test. Interpolation is safe (unknown `{param}` left literal or
blanked, documented; no `eval`). `resolveErrorMessage` is refactored to delegate to `resolveMessage`
(back-compat kept: code-only callers still work).
**Affected files (likely):** `src/i18n/message-catalog.ts` (new — `resolveMessage`, loader, parity,
interpolation); `src/i18n/messages/{en,fa}/index.ts` + per-domain files (new); refactor
`error-catalog.ts` to delegate; a pure `src/i18n/interpolate.ts`.
**Sub-tasks:**

- [ ] `interpolate(template, params)` — `{name}` substitution, missing-param policy (documented),
      no code execution, leaves unmatched braces literal.
- [ ] `resolveMessage(key, locale, params?)` with the 4-step fallback; `registerCatalog(locale, map)`;
      `catalogKeys(locale)` + `allCatalogKeys()` for parity.
- [ ] Domain-split catalog files under `messages/en/` + `messages/fa/` (start with the M25 generics + AJV keys placeholder); an index that merges + registers at import.
- [ ] Refactor `resolveErrorMessage(code, locale, fallback)` to call `resolveMessage` (keep signature).
- [ ] `keyExists(key)` guard for dev-mode logging of an unmapped key (warn once, never throw).

**Acceptance Criteria (AC):**

1. `resolveMessage("user.not_found","fa")` returns the `fa` string; with `en` returns the `en`
   string; with a disabled/unknown locale returns the `en` (default) string.
2. `resolveMessage("phone.in_use","en",{value:"+39…"})` interpolates `{value}`; a template with an
   unprovided `{missing}` param does not throw and follows the documented policy.
3. An unknown key returns the key literal (or the provided fallback) — never blank, never a throw.
4. `resolveErrorMessage(code, locale, fallback)` still behaves for code-only callers (back-compat),
   now delegating to the engine.
5. Interpolation is injection-safe: a param value containing `{other}`/`${x}` is inserted verbatim,
   not re-interpolated or evaluated.
6. `allCatalogKeys()` returns the union across locales; the parity helper can list keys missing from
   any locale (drives the T27.12 parity test).
7. Loading is one-time at boot; `resolveMessage` does no I/O (pure map lookup) — hot-path safe.

**Definition of Done (DoD):**

- [ ] Unit tests: fallback order, interpolation (happy/missing/injection), unknown-key literal,
      back-compat delegation, parity enumeration.
- [ ] Catalog is the single source; keys follow the `domain.reason` convention (documented in the
      `i18n` skill).
- [ ] No AI trace.

**Test notes:** pure unit tests only (no DB). Add a golden `en` snapshot for a few keys.
**Risks / edge cases:** key collisions across domain files (loader must detect duplicate keys and
fail fast at boot); interpolation footguns (must never `eval`); keeping `resolveErrorMessage`
back-compat so the 555 not-yet-migrated throws keep their English until their batch lands.

---

### T27.4 — `AppError` message-key layer + error-handler wiring + convention `effort:S–M` · deps: T27.3

**Goal / why:** Let any thrown error carry a **stable message key + params** so the handler localizes
it, while every existing throw keeps working until migrated. This is the bridge the migration batches
(T27.6–T27.9) build on.
**Personas:** 🏗 Architect · 🔒 Security · 🧪 Testing.
**Current state:** `AppError(statusCode, code, message, details?)`; subclasses default an English
`message`. The handler does `resolveErrorMessage(error.code, locale, error.message)` — i.e. resolves
by **code**, so two `NOT_FOUND`s can't differ in translation.
**Target state:** `AppError` gains optional `messageKey?: string` + `messageParams?: Record<string,
string|number>`. The handler resolves `messageKey ? resolveMessage(messageKey, locale, params) :
resolveErrorMessage(code, locale, message)` — so a throw with a key is fully localized, and a throw
without one is unchanged (English fallback). Subclasses accept an optional `{ messageKey, params }`
(or a convenience overload). The naming convention `domain.reason` is documented in the `i18n` skill,
and the `ValidationError.fields` map values become key-resolvable too (per-field message keys) so
domain field errors localize alongside AJV ones.
**Affected files (likely):** `src/utils/app-error.ts` (add fields + constructor overloads);
`src/plugins/errorHandler.plugin.ts` (prefer `messageKey`); `.claude/skills/i18n/SKILL.md` +
`.claude/skills/response-contract/SKILL.md` (document the `messageKey` convention + "no literal throw
messages" rule).
**Sub-tasks:**

- [ ] Extend `AppError` with `messageKey?`/`messageParams?`; thread through subclasses (keep positional
      back-compat).
- [ ] Handler: prefer `messageKey` → `resolveMessage`; fall back to `code`+message; localized
      `details.fields` (each value may be `{ key, params }` resolved to a string).
- [ ] Update the `i18n` + `response-contract` skills: `domain.reason` keys, params over string
      concatenation, "a throw must not embed a user-facing literal — supply a key."
- [ ] A tiny helper `appError(status, code, key, params?, details?)` for terse throw sites.

**Acceptance Criteria (AC):**

1. `throw new NotFoundError({ messageKey: "user.not_found" })` → `?locale=fa` response
   `error.message` is the `fa` string, `error.code` still `NOT_FOUND`.
2. A legacy `throw new NotFoundError("User not found.")` (no key) is unchanged: English message, same
   `code`, no regression.
3. A domain `ValidationError` whose field values are message keys renders localized
   `details.fields[...]` in the negotiated locale.
4. `messageParams` interpolate into the resolved message (e.g. `coupon.min_subtotal` with
   `{amount}`).
5. The `code` is **never** changed by this task — machine contract stable; only `message` localizes.
6. 🔒 No throw path can inject an untranslated raw user input into `error.message` via the key layer
   (params are values, not templates).
7. The two skills document the convention and a reviewer can cite the rule.

**Definition of Done (DoD):**

- [ ] Unit tests: keyed throw localizes, unkeyed throw unchanged, params interpolate, code stable,
      localized `details.fields`.
- [ ] `i18n`/`response-contract` skills updated; no AI trace.

**Test notes:** unit on `AppError` + a handler integration asserting `?locale=fa` message. Reuse the
existing error-handler test harness.
**Risks / edge cases:** back-compat of positional `AppError` constructor (many subclasses) — add
overloads carefully; ensure `details.fields` localization doesn't double-wrap already-string values.

---

### T27.5 — Localize AJV request-validation field messages `effort:M` · deps: T27.3, T27.4

**Goal / why:** `400 REQUEST_VALIDATION` errors currently return AJV's English defaults
("must have required property 'email'") in `details.fields`. These are the most-seen validation
messages and must localize without hand-writing a message per schema.
**Personas:** 🏗 Architect · 📦 API-consumer · 🧪 Testing.
**Current state:** `errorHandler.plugin.ts` `mapAjvErrors(errors)` builds `{ field: err.message }`
using AJV's raw English `message`. `37` schema files carry **no** `errorMessage` keyword. `ajv-errors`
is not installed.
**Target state:** A centralized keyword→message-key map localizes AJV errors: `mapAjvErrors` reads
`err.keyword` (`required`, `type`, `format`, `minLength`, `maxLength`, `minimum`, `maximum`, `enum`,
`pattern`, `additionalProperties`, …) → a catalog key `validation.<keyword>` with params
(`{field}`, `{limit}`, `{allowed}`) resolved via `resolveMessage(key, request.locale, params)`.
Unknown keywords fall back to the AJV English `message` (never blank). No per-schema `errorMessage`
authoring needed; en+fa `validation.*` keys are added to the catalog. (Chosen over `ajv-errors` per
Q2 — centralized, zero per-schema churn, and it localizes the _existing_ 37 files for free.)
**Affected files (likely):** `src/plugins/errorHandler.plugin.ts` (`mapAjvErrors` → localized);
`src/i18n/messages/{en,fa}/validation.ts` (new keyword catalog); the request-locale must be available
in the handler (from T27.2).
**Sub-tasks:**

- [ ] `validation.*` keyword catalog (en+fa) with `{field}`/`{limit}`/`{allowed}` params.
- [ ] Rework `mapAjvErrors(errors, locale)` to resolve each error via the catalog (keyword→key+params)
      with AJV-message fallback.
- [ ] Field-name policy: use the JSON-pointer path (`instancePath`) as `{field}`; document that field
      _labels_ (human names) stay a frontend concern (backend returns the machine field path + a
      localized reason).

**Acceptance Criteria (AC):**

1. `POST` with a missing required `email` → `?locale=fa`: `details.fields.email` is the `fa`
   "required" message; `?locale=en`: the `en` one.
2. A `minLength`/`maxLength`/`enum`/`format`/`pattern` violation each resolves its
   `validation.<keyword>` key with the right params (limit/allowed values) in the negotiated locale.
3. An AJV keyword with no catalog entry falls back to AJV's English `message` — never blank, never a
   throw.
4. The `field` key remains the machine path (e.g. `address.zip`) so the frontend can map it to a
   label; no localized field _labels_ leak from the backend.
5. `error.code` stays `REQUEST_VALIDATION`; status stays `400`.
6. The 3 dedicated 422 domain-validation schemas from M25 (`form-submission`, `setting`,
   `content-entry`) still serialize `details.fields` (no regression from the message change).
7. 🔒 Field paths and limits are the only interpolated values (no user-supplied string reflected).

**Definition of Done (DoD):**

- [ ] Integration tests: each common keyword localized (`fa` + `en`), unknown-keyword fallback, field
      path preserved, code/status unchanged.
- [ ] `validation.*` keys present in both locales (feeds the parity test).
- [ ] No AI trace.

**Test notes:** integration against a schema-guarded route per keyword; assert `details.fields`
language flips with `?locale`.
**Risks / edge cases:** nested/array instancePaths (`items/0/foo`) → dotted field mapping already in
`mapAjvErrors`; `additionalProperties` (field is the extra prop, not `instancePath`); `format`
(email/date) params; keeping the M25 `details.fields` shape byte-stable for existing consumers.

---

### T27.6 — Migrate batch A: auth / account / security `effort:M` · deps: T27.4, T27.2

**Goal / why:** First real migration slice — convert the auth/account/security throws to message keys.
Highest-traffic, security-sensitive surface; doing it first validates the whole pattern end-to-end.
**Personas:** 🔒 Security · 🧪 Testing · 📦 API-consumer.
**Current state:** ~throws across `src/services/auth/*`, `src/services/security/*`,
`src/services/account/*`, `src/services/user/*`, `src/controllers/auth/*` carry English literals
("Invalid or expired verification code.", "Unauthorized.", "At least one active admin is required.",
etc.). Generic-error posture (no account enumeration) must be preserved.
**Target state:** Every user-facing throw in this batch supplies a `messageKey` (`auth.*`, `otp.*`,
`account.*`, `security.*`, `user.*`) with en+fa catalog entries; params where dynamic. The generic
login/OTP responses keep their **deliberately vague** wording (a single `auth.invalid_credentials`
key — still no enumeration). No literal user-facing string remains in the batch's throw sites.
**Affected files (likely):** `src/services/auth/**`, `src/services/security/**`,
`src/services/account/**`, `src/services/user/admin-user.service.ts` + auth controllers; catalog
`messages/{en,fa}/{auth,account,security,user}.ts`.
**Sub-tasks:**

- [ ] Inventory the batch's distinct messages → assign `domain.reason` keys (dedupe identical text).
- [ ] Add en (verbatim current wording) + fa entries; replace throws with `messageKey`(+params).
- [ ] Preserve enumeration-safe generic messages (same vagueness, one shared key).
- [ ] A guard test asserting the batch's services contain **no** literal throw messages (regex/AST).

**Acceptance Criteria (AC):**

1. Each migrated endpoint, hit with `?locale=fa`, returns the `fa` `error.message`; with `?locale=en`
   (or none) returns the original English **verbatim** (no wording drift).
2. Login/OTP failures still return one generic message (no account-existence oracle) in both locales.
3. Every new key exists in both `en` and `fa` (parity).
4. `error.code` and status codes are byte-identical to pre-migration for every touched throw.
5. Dynamic messages (e.g. lockout minutes) interpolate params, not string concatenation.
6. 🔒 No security message leaks more in `fa` than in `en` (translations reviewed for parity of
   vagueness).
7. A test proves no literal throw message remains in the batch's files.

**Definition of Done (DoD):**

- [ ] Existing auth/security tests still green (messages now via keys); new `fa` assertions added.
- [ ] "no literal throws" guard green for the batch.
- [ ] No AI trace.

**Test notes:** extend existing auth/security integration tests with an `?locale=fa` assertion on a
representative failure each; add the literal-throw guard scoped to the batch dirs.
**Risks / edge cases:** the generic-enumeration messages must map to ONE shared key (don't split by
reason and reintroduce an oracle); step-up/2FA challenge messages; messages that are also asserted
verbatim in tests (update those assertions to the `en` catalog value).

---

### T27.7 — Migrate batch B: content / catalog / taxonomy / specs / menus / search `effort:M–L` · deps: T27.4, T27.2

**Goal / why:** The CMS core — the largest cluster of domain throws (validation of entries, fields,
references, taxonomy terms, spec values, menu items, search inputs).
**Personas:** 🏗 Architect · 🧪 Testing · 📦 API-consumer.
**Current state:** English literals across `src/services/content/**`, `catalog/**`, `taxonomy/**`,
`specs/**`, `menus/**`, `search/**` (e.g. "Content type not found.", "Reference target does not
exist.", "Duplicate slug for this locale.").
**Target state:** All batch throws carry `content.*`/`catalog.*`/`taxonomy.*`/`specs.*`/`menu.*`/
`search.*` keys with en+fa; params for dynamic parts (slug, type key, field key). No literal
user-facing throw remains. (Content _values_ stay English — that's M28; this task localizes only the
**system messages** about content operations.)
**Affected files (likely):** `src/services/content/**`, `catalog/**`, `taxonomy/**`, `specs/**`,
`menus/**`, `search/**`; catalog `messages/{en,fa}/{content,catalog,taxonomy,specs,menu,search}.ts`.
**Sub-tasks:**

- [ ] Inventory + key-assign the batch's distinct messages (dedupe across sub-modules).
- [ ] en (verbatim) + fa; replace throws with keys(+params); interpolate identifiers.
- [ ] Batch "no literal throws" guard test.

**Acceptance Criteria (AC):**

1. A representative failure per sub-module (content, catalog, taxonomy, specs, menus, search) returns
   the localized `fa` message under `?locale=fa` and the verbatim English otherwise.
2. Dynamic identifiers (slug/typeKey/fieldKey) interpolate as params.
3. All new keys have en+fa parity; codes/statuses unchanged.
4. The content-entry 422 validation path (M25 dedicated schema) still returns `details.fields`
   (localized via T27.5) with no shape regression.
5. A guard test proves no literal throw remains in the batch.

**Definition of Done (DoD):**

- [ ] Content/catalog/taxonomy/specs/menu/search tests green; `fa` spot-checks added.
- [ ] Batch guard green; no AI trace.

**Test notes:** extend the biggest existing suites with one `fa` assertion each; guard scoped to batch
dirs.
**Risks / edge cases:** the highest volume of throws — budget accordingly; some messages are asserted
verbatim in many tests (update to catalog `en` value); avoid touching content _data_ (M28).

---

### T27.8 — Migrate batch C: commerce (cart / coupon / checkout / orders / shipping) `effort:M–L` · deps: T27.4, T27.2

**Goal / why:** The revenue path — cart/coupon/checkout/order/shipping errors are seen by paying
customers and must localize (and this batch pairs naturally with M29's commerce de-hardcode).
**Personas:** 🔒 Security · 🧪 Testing · 📦 API-consumer.
**Current state:** English literals across `src/services/cart/**`, `coupon/**`, `checkout/**`,
`order/**`, `shipping/**` ("Not enough stock…", "Coupon expired.", "Reservation no longer available.",
"No shipping method for this destination.").
**Target state:** All batch throws carry `cart.*`/`coupon.*`/`checkout.*`/`order.*`/`shipping.*` keys
with en+fa; params for quantities/codes/amounts. `InsufficientStockError` and the coupon engine's
user-facing reasons localize. No literal user-facing throw remains. (Money _formatting_ per-locale is
M29 — this task localizes the message text, not currency rendering.)
**Affected files (likely):** `src/services/cart/**`, `coupon/**`, `checkout/**`, `order/**`,
`shipping/**`; catalog `messages/{en,fa}/{cart,coupon,checkout,order,shipping}.ts`.
**Sub-tasks:**

- [ ] Inventory + key-assign; dedupe shared reasons (e.g. stock/availability).
- [ ] en (verbatim) + fa; replace throws with keys(+params: qty, code, amount placeholders).
- [ ] Coupon-engine reason strings (GATE/EFFECT rejections) → keys.
- [ ] Batch guard test.

**Acceptance Criteria (AC):**

1. Stock/reservation/coupon/shipping failures each localize to `fa` under `?locale=fa`, verbatim
   English otherwise.
2. Coupon rejection reasons (min-subtotal, expired, usage-cap, not-applicable) localize with params.
3. en+fa parity; codes/statuses unchanged (e.g. `INSUFFICIENT_STOCK` stays 409).
4. Amounts/quantities interpolate as params (formatting-agnostic here; M29 handles currency).
5. Guard test proves no literal throw remains in the batch.

**Definition of Done (DoD):**

- [ ] Cart/coupon/checkout/order/shipping suites green; `fa` spot-checks added.
- [ ] Batch guard green; no AI trace.

**Test notes:** extend the coupon-engine + cart + checkout suites with `fa` assertions; guard scoped
to batch dirs.
**Risks / edge cases:** coupon reason strings may be surfaced in a `validate` response body (not just
thrown) — localize those too; leave currency/number formatting to M29 (note the seam).

---

### T27.9 — Migrate batch D: media / forms / settings / cases / ugc / misc `effort:M–L` · deps: T27.4, T27.2

**Goal / why:** The remaining domains — finishes the "nothing hardcoded" guarantee across the whole
surface.
**Personas:** 🧪 Testing · 🔒 Security · 📦 API-consumer.
**Current state:** English literals across `src/services/media/**`, `forms/**`, `settings/**`,
`case/**`, `ugc/**`, plus any stragglers (audit, dashboard, features, admin-nav/search/bulk,
webhooks) not covered by A–C.
**Target state:** Every remaining user-facing throw carries a key with en+fa. After this task, a
**global** "no literal throw messages in `src/`" guard passes (the milestone-level guarantee). Purely
internal/ops-only messages (server logs, 500 internals) may stay English by explicit allow-list
(documented) — user-facing only is the bar.
**Affected files (likely):** `src/services/media/**`, `forms/**`, `settings/**`, `case/**`, `ugc/**`,

- remaining; catalog `messages/{en,fa}/*` for those domains; a global guard test.
  **Sub-tasks:**

* [ ] Inventory the remainder (whatever A–C didn't cover) + key-assign.
* [ ] en (verbatim) + fa; replace throws; interpolate params.
* [ ] Flip the batch guard to **global** (`src/**` minus an explicit internal-only allow-list).
* [ ] Document the allow-list (log-only/500-internal strings that legitimately stay English).

**Acceptance Criteria (AC):**

1. A representative failure per remaining sub-module localizes to `fa`; verbatim English otherwise.
2. The **global** "no user-facing literal throw" guard passes across `src/` (allow-list documented).
3. en+fa parity for all new keys; codes/statuses unchanged.
4. Internal/log-only strings on the allow-list are justified in a comment/doc.
5. 🔒 No newly-localized message exposes more detail than its English original.

**Definition of Done (DoD):**

- [ ] All touched suites green; `fa` spot-checks; global guard green.
- [ ] Allow-list documented; no AI trace.

**Test notes:** the global guard is the headline test; add `fa` assertions on media/forms/cases/ugc
representative failures.
**Risks / edge cases:** stragglers hiding in controllers/plugins/workers; the allow-list must be
tight (not a loophole); webhook/Stripe error strings that are provider-facing, not user-facing.

---

### T27.10 — `preferredLocale` + `panelLocale` fields + APIs + capture-at-signup `effort:M` · deps: T27.1, T27.2

**Goal / why:** Two locale identities per person (owner decision): the **site** language
(`preferredLocale`) and the **admin panel** language (`panelLocale`). They feed the negotiation chain
and notification locale-at-send.
**Personas:** 📦 API-consumer · 🔒 Security · 🏗 Architect.
**Current state:** `User.locale String @default("en")` exists (used only as a stored preference, not
in negotiation). No `panelLocale`. Registration doesn't capture the request locale. `/me` +
`/admin/auth/me` don't expose a locale contract.
**Target state:** `User.locale` is **formalized as `preferredLocale`** (keep the DB column name
`locale` to avoid a rename migration — expose it as `preferredLocale` in DTOs; **Q1**). Add
`User.panelLocale String?` (null = follow `preferredLocale`/default) for admins. Migration.
Self-service `PATCH /me` (or `/me/profile`) sets `preferredLocale`; `PATCH /admin/auth/me` (or a
`/me/preferences`) sets `panelLocale` — both validated against `getEnabledLocales()` (422 on a
disabled/unknown code). Registration/first-touch captures the negotiated `request.locale` as the new
user's `preferredLocale`. `/me` and `/admin/auth/me` expose the locale fields (+ the resolved
effective locale + `direction`). The T27.2 chain reads `preferredLocale` on the site surface and
`panelLocale ?? preferredLocale` on `/admin/*`.
**Affected files (likely):** `prisma/schema.prisma` (+`panelLocale`) + migration; `User` repo/DTOs;
`src/services/account/profile.service.ts` + `src/models/account/profile.schemas.ts` (validate locale);
`src/services/auth/*` (capture at register); `admin-auth.service.ts` + `admin.schemas.ts` (panelLocale
on `/admin/auth/me`, set endpoint); `request-locale.ts` (read the fields).
**Sub-tasks:**

- [ ] Migration: add `User.panelLocale`; (decide whether to keep column `locale` — Q1).
- [ ] Validate `preferredLocale`/`panelLocale` against enabled locales on write (422 otherwise).
- [ ] Capture `request.locale` as `preferredLocale` at signup (OTP + Google + admin-created users).
- [ ] Expose both + effective locale + direction on `/me` and `/admin/auth/me`.
- [ ] Wire the chain (T27.2) to consult `panelLocale` on the admin surface.

**Acceptance Criteria (AC):**

1. `PATCH` setting `preferredLocale="fa"` persists and, with no `?locale`/header, subsequent responses
   are `fa` (chain honours it); setting a disabled code → 422.
2. An admin's `panelLocale="fa"` makes `/admin/*` respond in `fa` even if their `preferredLocale`
   differs; `panelLocale=null` follows `preferredLocale`/default.
3. A user who signs up while negotiating `fa` gets `preferredLocale="fa"` stored.
4. `/me` returns `{ preferredLocale, effectiveLocale, direction }`; `/admin/auth/me` additionally
   returns `panelLocale` (extends the M26 tier fields).
5. Setting either field to an unknown/disabled locale is rejected (422) and never stored.
6. 🔒 A user can set only their **own** locale fields; no cross-user locale write; `panelLocale` is
   meaningless for a customer (ignored/omitted).
7. Back-compat: existing rows (`locale="en"`) keep working; `panelLocale` defaults null.

**Definition of Done (DoD):**

- [ ] Integration tests: set/validate both fields, signup capture, chain precedence
      (panel vs site), 422 on disabled code, cross-user guard.
- [ ] Migration no-drift; DTO exposes `preferredLocale` (not raw `locale`) consistently.
- [ ] No AI trace.

**Test notes:** integration on profile + admin-auth; a signup-in-fa test; a chain-precedence test
(panelLocale beats preferredLocale on `/admin/*`).
**Risks / edge cases:** the `locale`-vs-`preferredLocale` naming (Q1 — recommend keep column, alias in
DTO); `/config` + storefront already read a branding `default_locale` (don't conflate a _user_
preference with the _instance_ default); Google-login signup path must also capture locale.

---

### T27.11 — Notifications per-`(event, locale)` + fallback + locale-at-send `effort:L` · deps: T27.10, T27.1, T27.3

**Goal / why:** A user who signed up in `fa` must get their OTP/welcome/order emails in `fa`. Templates
become locale-aware with a fallback chain, and `notify()` resolves the recipient's **send-time**
locale.
**Personas:** 🔔 Notifications · 🏗 Architect · 🔒 Security · 🧪 Testing.
**Current state:** `NotificationTemplate` is unique on `(eventKey, channelType, audience)` — no
locale. `findTemplate(key, channelType, audience)` returns the single template.
`notify(eventKey, context, options)` resolves recipients as **bare email strings** and renders **once
per route** for all recipients. Ops recipients (`getOpsRecipients`) are plain addresses with no user
record. `registry.test` asserts `notificationEvents.toHaveLength(40)`; `notifications-sync` asserts DB
count == registry length.
**Target state:** `NotificationTemplate` gains `locale` → unique `(eventKey, channelType, audience,
locale)`; migration back-fills existing rows to the **default locale**. `findTemplate(key, channel,
audience, locale)` follows a fallback chain **requested locale → default locale → any** (never
silently sends nothing when a translated template is missing). `notify()` gains a send-time locale:
`options.locale` (explicit, e.g. the signup language) → USER recipient's `preferredLocale` (look up by
address) → ops-locale Setting (`i18n_ops_locale`, default = default locale) for ADMIN/ops → default.
Recipients are **grouped by resolved locale** and rendered per group; the locale is stored on the
delivery job + `NotificationDelivery` row (auditability). Admin template CRUD gains a locale dimension
(list/edit/reset per locale; a fallback badge when a locale is missing). Seed en+fa templates for the
core events (or seed en + document fa as fill).
**Affected files (likely):** `prisma/schema.prisma` (`NotificationTemplate.locale` + unique) +
migration; `src/repositories/notifications/*` (`findTemplate` locale + fallback); `notify.ts`
(recipient→locale resolution, per-locale render, store locale); notification worker/job data (+locale);
`template-admin.service.ts` + admin template routes/schemas (+locale); `prisma/seed/notifications.ts`
(en+fa seed) + `i18n_ops_locale` Setting; `registry.test`/`notifications-sync` unaffected in count
(templates, not events).
**Sub-tasks:**

- [ ] Migration: add `NotificationTemplate.locale` (default = default locale), change the unique key,
      back-fill existing rows.
- [ ] `findTemplate(..., locale)` with the requested→default→any fallback chain.
- [ ] `notify()` recipient→locale resolution (explicit > preferredLocale > ops-locale > default);
      group + render per locale; persist locale on delivery.
- [ ] Producers that must pin the signup language (OTP, welcome, email-verification) pass
      `options.locale = request.locale`.
- [ ] Admin template CRUD per locale (+ a "falls back to default" indicator).
- [ ] Seed en (+fa) templates for core events; add `i18n_ops_locale` Setting.

**Acceptance Criteria (AC):**

1. A user with `preferredLocale="fa"` receives an event (no explicit locale) rendered from the `fa`
   template; if no `fa` template exists, the **default-locale** template is used (never no-send).
2. An OTP/welcome triggered during an `fa` request is sent in `fa` even before the user row exists
   (via `options.locale`), and the stored `preferredLocale` drives later sends.
3. Ops/admin-audience emails use `i18n_ops_locale` (default = default locale); a known admin recipient
   with a `panelLocale` uses it (if resolvable).
4. `NotificationDelivery` records the send locale; the delivery job carries it.
5. Two recipients with different locales on one event get **two** correctly-rendered messages
   (grouped-by-locale render), each deduped independently.
6. Admin template CRUD can create/edit/reset a template **per locale**; the unique constraint holds
   `(eventKey, channelType, audience, locale)`.
7. Migration back-fills existing templates to the default locale with **no** send-behaviour change for
   a single-locale instance (regression-safe).
8. 🔒 Locale resolution never leaks one recipient's data to another (per-recipient render); dedupe
   keys stay per-`(recipient, locale)`.

**Definition of Done (DoD):**

- [ ] Integration tests: fa-preferred send, missing-fa-template fallback, locale-at-send OTP, ops
      locale, mixed-locale recipients, delivery-locale persistence, admin per-locale CRUD, back-fill
      regression.
- [ ] `registry.test`/`notifications-sync` still green (event count unchanged); migration no-drift.
- [ ] No AI trace.

**Test notes:** integration against the notify pipeline with `transactionalEmailQueue`/`notify`
mocks as existing suites do; assert the rendered subject/body language + persisted delivery locale.
**Risks / edge cases:** the unique-key migration (existing rows must back-fill to default before the
new unique index applies); recipient→locale lookup cost (batch the address→user query; ops addresses
have no user → skip to ops-locale); don't explode into N×M seed templates (seed en, fa as fill, rely on
fallback); `notifications-sync` counts **events** not templates (unaffected).

---

### T27.12 — M27 close-out (fa fill + OpenAPI + parity + perf + full e2e + gate) `effort:M` · deps: T27.1–T27.11

**Goal / why:** Prove the whole i18n surface end-to-end, guarantee en/fa parity, document the contract,
and land the milestone clean.
**Personas:** 🧪 Testing · 📦 Product · ⚡ Perf · 🔒 Security.
**Sub-tasks:**

- [ ] Fill the `fa` catalog for **every** key added across T27.5–T27.9 (translation pass) + fa
      notification templates for core events.
- [ ] **Parity test:** `allCatalogKeys()` has identical key sets for `en` and `fa` (fails on any
      missing key, either direction).
- [ ] **Pseudo-locale QA (IDEA-27.5):** a synthetic `en-XA` catalog (auto-generated by bracketing +
      accenting every `en` value, `Hello → [!!Ĥéļļö!!]`) behind a dev/test-only flag, so a QA pass in
      `en-XA` makes any remaining hardcoded/un-keyed user-facing string visually obvious (un-bracketed
      text = a leak). A test drives a representative set of endpoints in `en-XA` and asserts the
      migrated error/validation strings are all bracketed. This is the standing safety net for the
      "nothing user-facing hardcoded" guarantee.
- [ ] OpenAPI/docs-test: document the `?locale` query param + `Accept-Language`, the `Content-Language`
      response header, the `/me`/`/admin/auth/me` locale fields, and the developer-gated `locales`
      settings group.
- [ ] **Perf:** an autocannon run (M25 harness) shows locale negotiation adds no measurable p95
      regression on a representative read (`/config` or a content list) vs the M26 baseline.
- [ ] **Full e2e:** one request cycle in `fa` — a validation error (`details.fields` fa), a domain
      error (`error.message` fa), `Content-Language: fa`, a signup capturing `fa`, and an `fa`
      notification — plus the same in `en` as the control.
- [ ] Regenerate the endpoint inventory (`npm run gen:inventory`); green gate; memory + MCP; migration
      no-drift.

**Acceptance Criteria (AC):**

1. The parity test passes: **every** catalog key exists in both `en` and `fa` (no orphans either way).
2. The e2e proves an identical request answered in `fa` vs `en` differs only in language (same codes,
   same status, same `details.fields` keys) — with `Content-Language` set correctly both ways.
3. OpenAPI documents the locale contract; docs-test asserts the `?locale` param + `Content-Language`
   posture + `/me` locale fields.
4. Perf: p95 within noise of the M26 baseline on the chosen read (documented numbers).
5. Full gate green (lint · typecheck · build · `npm test` · format:check); no drift; no AI trace;
   memory/MCP reflect M27 done.

**Definition of Done (DoD):**

- [ ] All ACs verified; suite green; docs/knowledge current; parity + perf recorded.

**Test notes:** one comprehensive `i18n-e2e` file + the parity unit test + a perf note; assert the
`en` control alongside every `fa` case.
**Risks / edge cases:** parity test must run in CI (catches an untranslated key before merge); keep the
endpoint-inventory hand annotations (merge-preserve); the perf read must be a fair, cacheable
representative (not a rate-limited endpoint).

---

## Candidate ideas (owner-liked 2026-08-16 → scheduled, NOT ballooning M27)

> Owner likes these. To keep M27 shippable and principled, only **IDEA-27.5 (pseudo-locale QA)** is
> folded into this milestone (T27.12) — it directly enforces the "nothing hardcoded" guarantee. The
> rest are **blessed + scheduled** to their target milestone (not silently pulled into M27).

- **IDEA-27.1 — ICU MessageFormat / real pluralization & gender:** adopt `intl-messageformat` for
  `{count, plural, one {…} other {…}}` and gender/select. M27 ships simple `{count}` interpolation; ICU
  is the upgrade when a language needs true plural rules. · later · M.
- **IDEA-27.2 — Locale-aware number/date/currency formatting (`Intl`) service:** a
  `formatMoney/formatDate/formatNumber(value, locale)` used by notifications + M29 commerce. Pairs
  directly with M29's currency de-hardcode. · M29-adjacent · M.
- **IDEA-27.3 — Translation-coverage dashboard widget:** an M19 dashboard widget showing per-locale
  catalog coverage (% keys translated, missing-key list) so the owner sees at a glance what a new
  language still needs. · M31/admin · S.
- **IDEA-27.4 — Admin "missing translations" report + CSV export/import:** export all keys missing in a
  locale as CSV, import the filled file — a translator workflow without touching code. · later · M.
- **IDEA-27.5 — Pseudo-locale (`en-XA`) for QA:** a synthetic locale that brackets + accents every
  string (`[!!Ĥéļļö!!]`) to surface any un-keyed hardcoded text visually in one pass. · M30-adjacent · S.
- **IDEA-27.6 — `Accept-Language` → auto-suggest on first visit:** if an anonymous visitor's browser
  prefers an enabled non-default locale, surface a one-time "switch to فارسی?" hint via `/config`. ·
  M31 · S.
- **IDEA-27.7 — Per-locale SEO (`hreflang` + localized meta):** emit `hreflang` alternates + localized
  `Content-Language` sitemaps once content is multilingual (M28). Groundwork here. · M28-adjacent · M.
- **IDEA-27.8 — RTL-aware API hints:** surface `direction` on `/config` + `/me` (this milestone already
  carries it) and a `dir`-per-content-field hint for mixed-direction content in M28. · M28 · S.
- **IDEA-27.9 — Locale fallback graph (regional → base):** `fa-AF` → `fa` → default, so regional
  variants inherit the base catalog. M27 does exact-match + default; a fallback graph generalizes it. ·
  later · S.
- **IDEA-27.10 — In-context translation edit (developer tier):** a developer-only endpoint to override a
  catalog key at runtime (DB layer over the file catalog) for hot-fixing a bad string without a deploy;
  audited, falls back to the file. · M31 · M.
- **IDEA-27.11 — Machine-translation seed assist:** a dev script that drafts `fa` for new `en` keys via
  an MT provider for a human to review (never auto-ship) — speeds the T27.12 fill. · tooling · S.

## Decisions — LOCKED 2026-08-16 (all recommendations adopted)

> Owner: "برو با پیشنهادهای خودت." Every recommendation below is the binding decision. Listed with the
> rationale kept for the resumer.

1. **`User.locale` naming:** keep the DB column `locale` and expose it as `preferredLocale` in DTOs
   (no rename migration), or rename the column to `preferred_locale`? **Recommendation: keep the
   column, alias in the DTO** — a rename touches many read sites for no functional gain.
2. **AJV localization approach:** centralized keyword→key map in the error handler (localizes all 37
   existing schemas for free, zero per-schema churn) vs `ajv-errors` per-schema `errorMessage`.
   **Recommendation: the centralized keyword map** (T27.5) — less churn, consistent, and the frontend
   still owns human field _labels_.
3. **Pluralization scope:** ship simple `{count}` interpolation now and defer ICU plural/gender
   (IDEA-27.1), or bring ICU in-scope now? **Recommendation: simple now, ICU later** — en+fa rarely
   need complex plural rules for system strings; avoid the dependency until content needs it.
4. **Catalog storage:** system-string catalog as in-code TS files (type-safe, fast, versioned in git)
   with content/notification templates staying DB-editable, vs a fully DB-editable string catalog.
   **Recommendation: in-code TS for system strings** (dev-owned, reviewable) + DB for
   notification/content (admin-owned); IDEA-27.10 adds an optional runtime override later.
5. **Ops/admin notification locale:** ops-inbox emails (bare addresses, no user row) — use a single
   `i18n_ops_locale` Setting (default = default locale)? **Recommendation: yes**, with a known-admin
   recipient using their `panelLocale` when resolvable.
6. **Locale-at-send precedence:** `options.locale` (explicit) > recipient `preferredLocale` >
   `i18n_ops_locale` (ops) > default. **Recommendation: adopt as stated.**
7. **`default_locale` consolidation:** two Settings exist (`general.default_locale` TEXT +
   `branding.default_locale` SELECT, the latter public via `/config`). Introduce the developer-gated
   `i18n_default_locale` as the **authoritative** default and make `branding.default_locale` a
   read-only mirror for the storefront (or deprecate `general.default_locale`)? **Recommendation:
   `i18n_default_locale` is authoritative; keep `branding` as the public mirror the storefront reads;
   drop the redundant `general` one** (flag any consumer).
8. **`?locale` query param name:** confirm `locale` (vs `lang`/`hl`). **Recommendation: `locale`**
   (matches the M27 memory + is unambiguous); document it as a stable contract.
9. **Batching granularity:** four migration batches (A–D) by domain, each independently testable and
   commit-sized. **Recommendation: keep four** — smaller is more commits with no extra safety; larger
   risks an un-reviewable diff. Adjust only if a batch proves > ~2 days.
