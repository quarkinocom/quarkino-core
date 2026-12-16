import { readFileSync } from "node:fs";
import { STATUS_CODES } from "node:http";
import { describe, expect, it } from "vitest";
import fastify from "fastify";
import {
  CODED_STATUSES,
  MULTIPART_REFUSAL_STATUSES,
  PRE_HANDLER_REFUSAL_CODES,
  PRE_HANDLER_REFUSAL_KEYS,
  PRE_HANDLER_REFUSAL_STATUS,
  codeForStatus,
} from "../../src/plugins/errorHandler.plugin.js";
import { catalogLocales, keyExists, resolveMessage } from "../../src/i18n/message-catalog.js";
import { ERROR_CODES } from "../../src/i18n/error-codes.js";
import { composeFirstParty } from "../helpers/composition.js";

// The messages are the units' (M76 D76.4): this file resolves them with no app.
await composeFirstParty();

/**
 * Every refusal produced BEFORE a handler runs answers in the house envelope,
 * under a code that names its own status (#924, #1038).
 *
 * Two refusals reach a client without any of our code choosing them: Fastify's
 * own (a content type it has no parser for, a body over the limit, a path
 * segment too long) and `@fastify/multipart`'s (not multipart, over the
 * ceiling, a stream that closed early). The error handler used to pass every
 * one of them through with `ERROR_CODES.BAD_REQUEST` and the library's literal
 * English string, so a 413 and a 415 both arrived carrying the name of 400.
 *
 * 🔴 Both halves of this file are derived from the INSTALLED packages, not from
 * a list written here, because a list is exactly what was wrong: the statuses
 * were enumerated by hand from the two issues, and the two issues had found two
 * of the thirteen. A dependency bump that adds a refusal reddens this file
 * instead of falling through to the generic branch.
 *
 * The blind spot, stated: this reads what the libraries DEFINE, not what they
 * can reach on our routes. A code defined and never thrown is covered here for
 * nothing, which costs a table row. The opposite — thrown and not covered —
 * is the one that cannot happen.
 */

/** `@fastify/multipart` defines its errors locally and exports none of them. */
function multipartErrors(): { code: string; status: number }[] {
  const source = readFileSync("node_modules/@fastify/multipart/index.js", "utf8");
  const out: { code: string; status: number }[] = [];
  const pattern = /createError\(\s*'([A-Z_]+)'\s*,\s*'[^']*'\s*,\s*(\d+)\s*\)/g;
  for (const match of source.matchAll(pattern)) {
    out.push({ code: match[1]!, status: Number(match[2]) });
  }
  return out;
}

/** Fastify exports its own error constructors; each carries its status. */
function frameworkErrors(): { code: string; status: number }[] {
  return Object.entries(fastify.errorCodes)
    .map(([code, Ctor]) => {
      const instance = new (Ctor as new () => { statusCode?: number })();
      return { code, status: instance.statusCode ?? 0 };
    })
    .filter((row) => row.status >= 400);
}

/** The name HTTP itself gives a status — `413` → `PAYLOAD_TOO_LARGE`. */
function nameOfStatus(status: number): string {
  return (STATUS_CODES[status] ?? "").toUpperCase().replace(/[^A-Z0-9]+/g, "_");
}

describe("the multipart parser's refusals", () => {
  const defined = multipartErrors();

  it("reads the installed package's error table — eight sub-500, measured 2026-09-18", () => {
    // A floor on the DERIVATION. The regex reads a third-party file whose
    // formatting is not ours to rely on; if it stops matching, the coverage
    // assertion below passes over an empty set and says nothing at all.
    expect(defined.length, "the multipart error derivation has collapsed").toBeGreaterThanOrEqual(
      10,
    );
    expect(defined.map((e) => e.code)).toContain("FST_REQ_FILE_TOO_LARGE");
  });

  it("answers every sub-500 one of them from the handler's table", () => {
    const refusable = defined.filter((e) => e.status < 500).map((e) => e.code);
    expect(refusable.length).toBeGreaterThanOrEqual(8);
    const missing = refusable.filter((code) => !PRE_HANDLER_REFUSAL_CODES.includes(code));
    expect(
      missing,
      "These are refusals a client can receive. Without a row in `PRE_HANDLER_REFUSALS` they " +
        "fall through to the generic branch and arrive with the library's own English string:\n" +
        `  ${missing.join("\n  ")}`,
    ).toEqual([]);
  });

  it("keeps the package's status except where it is named as overridden", () => {
    /**
     * The two overrides, and the whole of them. Written here rather than read
     * off the table, so the table cannot move a status quietly: the plugin's
     * own choice is the default and a departure from it costs an edit in two
     * files and a sentence saying why.
     *
     * 406 is "nothing I can produce satisfies your `Accept`" (RFC 9110
     * §15.5.7) and neither of these is about what the caller will accept —
     * one is a request body in the wrong format (415's sentence exactly, and
     * the one Fastify's own content-type check already answers with on the
     * same routes), the other a malformed field inside a body that WAS
     * multipart, which is a 400.
     */
    const OVERRIDDEN: Readonly<Record<string, number>> = {
      FST_INVALID_MULTIPART_CONTENT_TYPE: 415,
      FST_INVALID_JSON_FIELD_ERROR: 400,
    };
    const drifted = defined
      .filter((e) => e.status < 500)
      .map((e) => ({
        code: e.code,
        want: OVERRIDDEN[e.code] ?? e.status,
        got: PRE_HANDLER_REFUSAL_STATUS[e.code],
      }))
      .filter((row) => row.got !== row.want);
    expect(
      drifted,
      "A row answering a status neither the package chose nor this test names as an override:\n" +
        drifted.map((r) => `  ${r.code}: ${r.got} (expected ${r.want})`).join("\n"),
    ).toEqual([]);
    // And the overrides are live rather than leftovers from a version that has
    // moved on: both codes must still be defined by the installed package.
    const live = new Set(defined.map((e) => e.code));
    expect(Object.keys(OVERRIDDEN).filter((code) => !live.has(code))).toEqual([]);
  });

  it("publishes exactly the statuses its rows answer with", () => {
    // `MULTIPART_REFUSAL_STATUSES` is what the route-declaration guard demands.
    // Derived from the table, and asserted to be, because the failure it would
    // hide is silent in the direction that matters: a status added to the table
    // and not to the list leaves nine routes declaring one fewer than they
    // answer, which is #924 exactly.
    const fromRows = [...new Set(Object.values(PRE_HANDLER_REFUSAL_STATUS))].sort((a, b) => a - b);
    expect([...MULTIPART_REFUSAL_STATUSES]).toEqual(fromRows);
    expect(fromRows).toEqual([400, 413, 415]);
  });

  it("covers nothing the package does not define", () => {
    // The other direction. A row for a code the installed version dropped is a
    // row nobody will ever reach, and it reads as coverage — which is how an
    // allowlist rots into a decoration.
    const live = new Set(defined.map((e) => e.code));
    const stale = PRE_HANDLER_REFUSAL_CODES.filter((code) => !live.has(code));
    expect(
      stale,
      `rows for errors this version no longer defines:\n  ${stale.join("\n  ")}`,
    ).toEqual([]);
  });
});

describe("a refusal's code names its own status", () => {
  it("agrees with HTTP's own name for every status the framework can produce", () => {
    const statuses = [...new Set(frameworkErrors().map((e) => e.status))].filter((s) => s < 500);
    expect(statuses.length, "the fastify error derivation has collapsed").toBeGreaterThanOrEqual(4);
    const wrong = statuses
      .map((status) => ({ status, got: codeForStatus(status), want: nameOfStatus(status) }))
      .filter((row) => row.got !== row.want);
    expect(
      wrong,
      "A code that names a status other than its own is a response contradicting itself: a " +
        "client switching on `error.code` and one switching on the status read it two ways.\n" +
        wrong.map((r) => `  ${r.status} → ${r.got} (HTTP calls it ${r.want})`).join("\n"),
    ).toEqual([]);
  });

  it("names no status the framework cannot produce", () => {
    // Same rot, the other way: a row for a status nothing reaches.
    const reachable = new Set(frameworkErrors().map((e) => e.status));
    // 415 arrives from the multipart plugin's override as well as from
    // Fastify's content-type check, so it is reachable either way.
    const stale = CODED_STATUSES.filter((status) => !reachable.has(status));
    expect(stale, `rows for statuses nothing produces: ${stale.join(", ")}`).toEqual([]);
  });

  it("falls back to 400's name, and only for 400", () => {
    // The default is the one place the rule is not enforced, so it is asserted:
    // an unmapped status gets `BAD_REQUEST`, which is correct for 400 and wrong
    // for everything else — which is why the coverage test above exists.
    expect(codeForStatus(400)).toBe(nameOfStatus(400));
    expect(codeForStatus(499)).toBe(nameOfStatus(400));
  });
});

/**
 * AC 5 — the untranslated string asserted by its ABSENCE, once, for every route
 * that can produce one.
 *
 * A scenario can only assert the message it happens to trigger. The property
 * these paths need is stronger and is not per-route at all: a key missing from
 * one locale does not fail, it falls back — to `resolveMessage`'s `fallback`,
 * which on this path is the library's own English sentence. So the check is on
 * the KEYS, where a hole is visible without reaching any endpoint.
 */
describe("no refusal can fall back to a library's English string", () => {
  const locales = catalogLocales();

  it("every pre-handler message key is present in every registered locale", () => {
    expect(PRE_HANDLER_REFUSAL_KEYS.length).toBeGreaterThanOrEqual(4);
    expect(
      locales.length,
      "no locales registered — the sweep would assert nothing",
    ).toBeGreaterThan(1);
    const holes = PRE_HANDLER_REFUSAL_KEYS.flatMap((key) =>
      locales.filter((locale) => !keyExists(key, locale)).map((locale) => `  ${locale}: ${key}`),
    );
    expect(
      holes,
      "A key absent from a locale does not fail — it falls back to the multipart plugin's own " +
        `English string, on a response stamped Content-Language for that locale.\n${holes.join("\n")}`,
    ).toEqual([]);
  });

  it("and the codes those refusals carry resolve too", () => {
    // `UNSUPPORTED_MEDIA_TYPE`, `PAYLOAD_TOO_LARGE` and `URI_TOO_LONG` are
    // resolved BY CODE — nothing throws them, so a catalogue entry is the only
    // wording they can have, and without one they would answer with whatever
    // English sentence the framework attached.
    for (const code of [
      ERROR_CODES.UNSUPPORTED_MEDIA_TYPE,
      ERROR_CODES.PAYLOAD_TOO_LARGE,
      ERROR_CODES.URI_TOO_LONG,
    ]) {
      for (const locale of locales) {
        expect(keyExists(code, locale), `${code} missing from ${locale}`).toBe(true);
      }
    }
  });

  it("no locale answers with the English one", () => {
    // Parity alone is satisfied by a `fa` catalogue that copied `en`. The two
    // renderings must differ, or "translated" is a claim nothing distinguishes
    // from the defect.
    const same = PRE_HANDLER_REFUSAL_KEYS.filter(
      (key) => resolveMessage(key, "fa") === resolveMessage(key, "en"),
    );
    expect(same, `keys whose fa rendering is its en one:\n  ${same.join("\n  ")}`).toEqual([]);
  });
});
