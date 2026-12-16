import type { FastifyRequest } from "fastify";
import { FALLBACK_LOCALE } from "./locales.js";
import { parseAcceptLanguage } from "./accept-language.js";
import { catalogLocales } from "./message-catalog.js";
import { PSEUDO_LOCALE, isPseudoLocaleEnabled } from "./pseudo.js";
import { getDefaultLocale, getEnabledLocales } from "../services/i18n/locale-settings.js";

/**
 * Resolve the locale to answer a request in (M27 T27.2). The negotiation chain,
 * most-specific first:
 *
 *   1. `?locale=` query   — explicit + cache-friendly, wins over everything;
 *   2. `Accept-Language`  — RFC 7231 q-values, first ENABLED match (regional
 *                           tags fall back to their base, e.g. `fa-IR` → `fa`);
 *   3. the authed user's stashed locale — admin `panelLocale` (T27.10) →
 *      `preferredLocale`, or a customer's `userLocale` (set by the auth plugins,
 *      so no extra DB hit here);
 *   4. the Setting default (`getDefaultLocale`).
 *
 * Each candidate is validated against the enabled set; anything unknown/garbage
 * is skipped, so a hostile `?locale=<script>` or a broken `Accept-Language` can
 * never 500 or reflect — the worst case is the default locale. Resolved ONCE
 * per request and memoized on `request.localeCode`.
 */
export async function resolveRequestLocale(request: FastifyRequest): Promise<string> {
  if (request.localeCode) return request.localeCode;
  let resolved: string;
  try {
    resolved = await negotiate(request);
  } catch {
    // Locale is advisory — a failure here must never break the request.
    resolved = FALLBACK_LOCALE;
  }
  request.localeCode = resolved;
  return resolved;
}

async function negotiate(request: FastifyRequest): Promise<string> {
  const enabled = await getEnabledLocales();
  // The pseudo-locale (en-XA, T27.12) is a dev/test QA aid — acceptable via
  // `?locale`/`Accept-Language` when enabled, without being a stored/enabled row.
  const pseudo = isPseudoLocaleEnabled();
  const pick = (candidate: unknown): string | undefined =>
    typeof candidate === "string" &&
    (enabled.includes(candidate) || (pseudo && candidate === PSEUDO_LOCALE))
      ? candidate
      : undefined;

  // 1) explicit query parameter
  const query = request.query as { locale?: unknown } | undefined;
  const fromQuery = pick(query?.locale);
  if (fromQuery) return fromQuery;

  // 2) Accept-Language (ordered by q; regional tag then its base)
  for (const tag of parseAcceptLanguage(request.headers["accept-language"])) {
    const match = pick(tag);
    if (match) return match;
  }

  // 3) the authenticated principal's stored preference (no extra DB hit —
  //    the auth plugins stash it). Admin panel language (T27.10) wins on the
  //    admin surface, else the site preference.
  const fromUser = pick(
    request.adminUser?.panelLocale ?? request.adminUser?.preferredLocale ?? request.userLocale,
  );
  if (fromUser) return fromUser;

  // 4) the configured default (always an enabled locale)
  return getDefaultLocale();
}

/**
 * The first language in `Accept-Language` this instance has words for (#685).
 *
 * Pure and free — no cache read, no query, no `await`. That is the whole point:
 * it reads the CATALOGUE rather than the enabled-locale set,
 * because reading the setting would cost a query on the one path that must cost
 * none. A locale that is catalogued but disabled would be answered in — an
 * acceptable trade for a refusal message, and better than answering everybody
 * in English.
 *
 * It lives here rather than in the abuse gate that first needed it because it
 * now has a second caller: the error handler resolves a 429's message the same
 * way, so that a refusal from the limiter and a refusal from the gate are the
 * same string produced by the same function rather than two strings that happen
 * to agree (#683). One definition is what makes that guarantee structural.
 */
export function languageOfHeader(header: string | undefined): string {
  const known = catalogLocales();
  for (const tag of parseAcceptLanguage(header)) {
    if (known.includes(tag)) return tag;
  }
  return "en";
}
