---
name: i18n
description: Multilingual rules for this backend — locale negotiation, the message-catalog approach for system strings, per-locale content (sisterhood) vs mapping, notification locale-at-send, and the "nothing user-facing hardcoded" rule. Use whenever adding user-facing text, a model with human-readable fields, a notification, or an endpoint that returns localizable data.
---

# Internationalization (i18n)

The product ships multilingual and white-label. Initial locales: **`en` + `fa`**; more are added later **purely by dropping a translation file** — never by touching code. Nothing user-facing is hardcoded. (Foundations land in M25/M27; content in M28. This skill states the rules to follow from now on.)

## The golden rule

**No user-facing string is hardcoded as the final word** — not errors, validation messages, labels, emails, or notifications. Text comes from a **catalog keyed by a stable code/key**, resolved per request locale, with the default locale as fallback. A literal English string may exist only as a fallback behind a code.

## Locale negotiation (read path)

Resolve the request locale via `src/i18n/request-locale.ts`, first match wins:

1. `?locale=` query (preferred for **content** — cache-key friendly, shareable).
2. `Accept-Language` header (RFC, q-value parsed — for system/API messages).
3. The authenticated user's `preferredLocale`.
4. The Setting `default_locale`.

Validate against the **enabled** locales; an unknown locale falls back to the default — **never 500**. Emit `Content-Language`, and `Vary: Accept-Language` where the header influences the body.

## System strings — the catalog

- Every error carries a **stable code** (`src/i18n/error-codes.ts`); the message is resolved through `resolveErrorMessage(code, locale, fallback)` (`src/i18n/error-catalog.ts`). Add a granular code + catalog entry rather than a bare string. See the `response-contract` skill.
- Validation messages resolve the same way (a global validation catalog + per-module domain catalogs).
- Adding a language = add its catalog file; no code change.

## Data — two patterns

- **Sisterhood (row-per-locale)** for large content (`Entry`): each locale is its own row, linked to its translations by a shared `sisterhood` token; the same slug can repeat per locale. Reads pick the row for the negotiated locale (the instance's default locale when none is asked for). There is **no fallback to another language**: when the entry has no published row in that locale, the read answers 404 — `content.locale_not_available` with `availableLocales` when a sibling exists in another locale, so the front end can offer a switch, otherwise `content.not_found` (`notFoundInLocale` in `src/services/content/content-read.service.ts`).
- **Mapping (locale→value)** for small models — taxonomy/terms/tags, spec names, content-type/form names, setting labels, coupon/shipping names: store a per-locale map, not extra rows.

## Two user/admin locale fields

- `preferredLocale` — the **site** language (drives subsequent visits).
- `panelLocale` — the **admin panel** language (per-admin, with a default).

## Notifications

- Templates are per **`(eventKey, locale)`** with a **fallback chain to the default locale** — so a 5th language never means an N×M explosion; author for active locales, others fall back.
- **Locale-at-send-time:** resolve the recipient's locale at enqueue and store it on the notify job. An OTP/welcome email is sent in the language the user used at signup; later sends use their `preferredLocale`.

## Who enables languages

Activating locales (and root language settings) is gated to the **Developer/Owner tier**, above super-admin. Regular admins don't see the language-activation controls.

## Message-key convention (M27 T27.4 — the implemented mechanism)

- Every user-facing `throw` supplies a stable **`messageKey`** (+ optional `params`), NOT a hardcoded sentence. Keys are dotted **`domain.reason`** (`user.not_found`, `coupon.min_subtotal`, `cart.line_not_found`). The `code` (machine, from `ERROR_CODES`) stays coarse and stable; only the human `message` localizes.
- Throw with the init object: `throw new NotFoundError({ messageKey: "user.not_found" })` or with params: `throw new ConflictError({ messageKey: "phone.in_use", params: { value } })`. A bare-string throw (`new NotFoundError("…")`) still works (English, un-localized) — but a NEW user-facing throw must use a key.
- Prefer **`params` over string concatenation** — `resolveMessage` interpolates `{name}` tokens (single-pass, injection-safe). Never build a sentence by `+`.
- Catalog files are `src/i18n/messages/{en,fa}/<domain>.ts` (a flat `Record<domain.reason, string>`), merged via `mergeCatalog` (fails fast on a duplicate key). `en` is the authoring baseline; **every key must exist in `fa` too** (the parity test enforces it).
- AJV request-validation field messages localize centrally (keyword → `validation.<keyword>` key) — do not hand-write `errorMessage` per schema.
- `details.fields` values that ARE catalog keys are localized by the handler; plain strings pass through.
