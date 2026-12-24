import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { interpolate } from "../../src/i18n/interpolate.js";
import { mergeCatalog } from "../../src/i18n/merge-catalog.js";
import {
  allCatalogKeys,
  catalogKeys,
  keyExists,
  registerCatalog,
  resolveMessage,
} from "../../src/i18n/message-catalog.js";
import { catalogueParity, describeParityGaps } from "../../src/i18n/catalogue.js";
import { resolveErrorMessage } from "../../src/i18n/error-catalog.js";
import { composeFirstParty, firstPartyI18n } from "../helpers/composition.js";

// The messages are the units' (M76 D76.4): this file resolves them with no app.
await composeFirstParty();

// What the core ships: the first-party units' catalogues (M76 D76.4).
const { catalogues: FIRST_PARTY_CATALOGUES, messages: firstPartyMessages } = await firstPartyI18n();

/**
 * M27 T27.3 — the message-key catalog engine (interpolation, fallback, parity).
 *
 * 🔴 Parity is not liveness, and this file deliberately does not assert it.
 * #997 asked for a liveness check "beside the parity check", and by the time it
 * was executed one already existed: `test/endpoint/_meta/message-key-reachability.test.ts`
 * fails naming any catalogue key nothing in the codebase can produce. A second
 * implementation of the same question is how two rules drift and each is
 * believed to cover what the other does, so the pointer is here instead of the
 * duplicate — what this file guarantees is that `en` and `fa` say the same
 * things, not that anything says them.
 */
describe("interpolate", () => {
  it("substitutes {name} tokens, stringifying values", () => {
    expect(interpolate("Hi {name}, you have {n} items", { name: "Ava", n: 3 })).toBe(
      "Hi Ava, you have 3 items",
    );
  });
  it("leaves a missing param's token literal (never throws)", () => {
    expect(interpolate("Hi {name}", {})).toBe("Hi {name}");
    expect(interpolate("no params here", undefined)).toBe("no params here");
  });
  it("is injection-safe — a value with braces is inserted verbatim, not re-scanned", () => {
    expect(interpolate("{a}", { a: "{b}", b: "SECRET" })).toBe("{b}");
    expect(interpolate("{a}", { a: "${x}" })).toBe("${x}");
  });
});

describe("mergeCatalog", () => {
  it("merges domain maps and throws on a duplicate key", () => {
    expect(mergeCatalog([{ "a.b": "1" }, { "c.d": "2" }])).toEqual({ "a.b": "1", "c.d": "2" });
    expect(() => mergeCatalog([{ "a.b": "1" }, { "a.b": "2" }])).toThrow(/Duplicate/);
  });
});

describe("resolveMessage", () => {
  it("resolves the requested locale, falling back to the en baseline", () => {
    expect(resolveMessage("INTERNAL_SERVER_ERROR", "fa")).toBe("خطایی رخ داد.");
    expect(resolveMessage("INTERNAL_SERVER_ERROR", "en")).toBe("Something went wrong.");
    // Unknown locale → en baseline.
    expect(resolveMessage("INTERNAL_SERVER_ERROR", "de")).toBe("Something went wrong.");
  });

  it("uses the caller fallback then the key literal for an unknown key", () => {
    expect(resolveMessage("nope.missing", "en", { fallback: "Fallback text" })).toBe(
      "Fallback text",
    );
    expect(resolveMessage("nope.missing", "en")).toBe("nope.missing");
  });

  it("interpolates params into the resolved template", () => {
    registerCatalog("en", { "phone.in_use": "The number {value} is in use." });
    registerCatalog("fa", { "phone.in_use": "شماره {value} در حال استفاده است." });
    expect(resolveMessage("phone.in_use", "en", { params: { value: "+39" } })).toBe(
      "The number +39 is in use.",
    );
    expect(resolveMessage("phone.in_use", "fa", { params: { value: "+39" } })).toBe(
      "شماره +39 در حال استفاده است.",
    );
  });

  it("keyExists / catalogKeys / allCatalogKeys expose the registered set", () => {
    expect(keyExists("INTERNAL_SERVER_ERROR", "fa")).toBe(true);
    expect(keyExists("totally.absent", "en")).toBe(false);
    expect(catalogKeys("en")).toContain("REQUEST_VALIDATION");
    expect(allCatalogKeys()).toEqual(expect.arrayContaining(["INTERNAL_SERVER_ERROR"]));
  });
});

describe("resolveErrorMessage (back-compat façade)", () => {
  it("delegates to the engine, using the code as key and the fallback message", () => {
    expect(resolveErrorMessage("REQUEST_VALIDATION", "fa", "x")).toBe(
      "درخواست نامعتبر است. لطفاً فیلدهای مشخص‌شده را بررسی کنید.",
    );
    // An un-migrated code keeps its supplied English fallback.
    expect(resolveErrorMessage("NOT_FOUND", "en", "User not found.")).toBe("User not found.");
  });
});

describe("catalog parity (en ⇄ fa)", () => {
  it("each unit's fa catalogue has its en catalogue's keys, and no other (M72 T72.6)", () => {
    // Per owner, so a key that moved units in one locale and not the other is
    // named with its unit, rather than hidden by the merged key sets agreeing.
    const gaps = catalogueParity(FIRST_PARTY_CATALOGUES, ["en", "fa"]);
    expect(gaps, describeParityGaps(gaps).join("\n")).toEqual([]);
    const units = new Set(FIRST_PARTY_CATALOGUES.map((catalogue) => catalogue.unit));
    expect([...units].sort()).toEqual([
      "chat_bots",
      "commerce",
      "content",
      "engagement",
      "helpdesk",
      "kernel",
      "payments",
      "wallet",
    ]);
  });

  it("en and fa have the identical key set (no orphan either direction)", () => {
    // Note: the resolveMessage test above registers `phone.in_use` into BOTH
    // locales, so full parity still holds within this file's module graph.
    const en = new Set(catalogKeys("en"));
    const fa = new Set(catalogKeys("fa"));
    const missingInFa = [...en].filter((k) => !fa.has(k));
    const missingInEn = [...fa].filter((k) => !en.has(k));
    expect({ missingInFa, missingInEn }).toEqual({ missingInFa: [], missingInEn: [] });
  });
});

describe("pseudo-locale en-XA (M27 T27.12 / IDEA-27.5)", () => {
  it("brackets + accents the en value while preserving {param} placeholders", () => {
    const out = resolveMessage("user.not_found", "en-XA");
    expect(out).toMatch(/^\[!!.*!!\]$/); // bracketed
    expect(out).not.toBe(resolveMessage("user.not_found", "en")); // accented, not plain

    // Placeholders survive pseudoization and interpolate with the raw value.
    const withParam = resolveMessage("feature.unknown", "en-XA", { params: { key: "reviews" } });
    expect(withParam).toContain("reviews");
    expect(withParam).toMatch(/^\[!!.*!!\]$/);
  });
});

describe("placeholder dialect (#562)", () => {
  // The catalogues are imported directly rather than read through
  // `catalogKeys`/`resolveMessage`, so this sees the authored baseline and not
  // whatever the tests above happened to register into the runtime registry.
  const catalogues: ReadonlyArray<readonly [string, Readonly<Record<string, string>>]> = [
    ["en", firstPartyMessages("en")],
    ["fa", firstPartyMessages("fa")],
  ];

  /** The one dialect `interpolate` implements: `{name}`, word characters only. */
  const VALID_PLACEHOLDER = /\{\w+\}/g;

  /**
   * Anything a reader could mistake for a placeholder: an optional `$`, one or
   * two braces, anything inside, one or two closing braces. Every hit must then
   * BE the canonical form.
   *
   * This enumerates candidates rather than stripping the valid form and looking
   * at what is left, because strip-and-check has a blind spot a sabotage run
   * found: `${name}` contains `{name}`, so stripping leaves a bare `$` and the
   * message passes — while `interpolate` renders it `$<value>`, stray sigil and
   * all.
   */
  const PLACEHOLDER_CANDIDATE = /\$?\{\{?[^{}]*\}\}?/g;

  it("every placeholder is the single-brace form the interpolator substitutes", () => {
    // `{{name}}` was authored in six catalogues and rendered as a literal
    // `{name}` to the user, because the regex matched the inner pair and left
    // the outer one standing. Banning `{{` alone would only close the dialect
    // we happen to have been bitten by; requiring every candidate to be exactly
    // `{name}` rejects `{ name }` and `${name}` too — a third dialect cannot
    // arrive quietly.
    const offenders: string[] = [];
    for (const [locale, catalogue] of catalogues) {
      for (const [key, message] of Object.entries(catalogue)) {
        for (const candidate of message.match(PLACEHOLDER_CANDIDATE) ?? []) {
          if (!/^\{\w+\}$/.test(candidate)) {
            offenders.push(`${locale}:${key} — ${candidate} in ${JSON.stringify(message)}`);
          }
        }
        // A brace the candidate scan never paired (`{name` on its own).
        const unpaired = message.replace(PLACEHOLDER_CANDIDATE, "");
        if (unpaired.includes("{") || unpaired.includes("}")) {
          offenders.push(`${locale}:${key} — unpaired brace in ${JSON.stringify(message)}`);
        }
      }
    }
    expect(
      offenders,
      `messages with a non-\`{name}\` placeholder:\n${offenders.join("\n")}`,
    ).toEqual([]);
  });

  it("the scan is non-vacuous — it reaches both catalogues and real placeholders", () => {
    // A green assertion over an empty list is the failure mode of every derived
    // check. These floors are well under the current counts (~800 messages,
    // ~690 placeholders per the #562 census) and only catch the scan finding
    // nothing because an import moved.
    for (const [locale, catalogue] of catalogues) {
      const messages = Object.values(catalogue);
      expect(messages.length, `${locale} catalogue looks empty`).toBeGreaterThan(300);
      const placeholders = messages.join("").match(VALID_PLACEHOLDER) ?? [];
      expect(placeholders.length, `${locale} found no placeholders at all`).toBeGreaterThan(100);
    }
  });
});

describe("every key the code asks for is registered (#1070)", () => {
  // The parity block above compares en against fa. Its reference set is the
  // sibling copy, so a key absent from BOTH locales satisfies it perfectly —
  // which is how `authz.forbidden`, `content_type.not_found`, `error.forbidden`
  // and `order.transition_not_allowed` reached live throw sites unregistered.
  // Each fell through to `fallback: error.message`, the class default, so the
  // caller was answered in English in every locale.
  //
  // This rule compares against the DEMAND instead: the keys `src/` actually
  // names. Both sides are derived — the catalogue from the loader, the demand
  // from the tree — so neither can rot into a copy that the other vouches for.
  //
  // What it does NOT cover, stated so nobody credits it with more:
  //   · keys built at run time (`security.activity.sign_in_failed.${reason}`)
  //     are invisible to a literal scan;
  //   · registries that MAP to keys (CUSTOMER_VISIBLE_ACTIONS and nine others)
  //     resolve today and are checked by nothing;
  //   · it proves a key is registered, never that the message is right.
  // It is a floor, and the floor is the part that can be mechanical.
  //
  // The catalogue is the composition installed above: every registered unit's,
  // so in a fork a project's key is held to the project's catalogue (#1380).

  const SRC = new URL("../../src/", import.meta.url).pathname;

  /** The three literal forms in which this codebase names a message key. */
  const FORMS = [
    /messageKey\s*[:=]\s*"([a-z0-9_.]+)"/g,
    /resolveMessage\(\s*"([a-z0-9_.]+)"/g,
    /\bt\(\s*"([a-z0-9_.]+)"/g,
  ];

  function tsFiles(dir: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      // The catalogues declare keys rather than ask for them: the kernel's, and
      // each module's in its own tree (M72 T72.6), a project's included.
      if (entry.isDirectory()) {
        if (
          full.endsWith("/i18n/messages") ||
          /\/modules\/[a-z_]+\/messages$/.test(full) ||
          /\/projects\/.+\/messages$/.test(full)
        ) {
          continue;
        }
        out.push(...tsFiles(full));
      } else if (entry.name.endsWith(".ts")) {
        out.push(full);
      }
    }
    return out;
  }

  const files = tsFiles(SRC);
  const demanded = new Map<string, string>(); // key → first file that asks for it
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    for (const form of FORMS) {
      for (const match of source.matchAll(form)) {
        // The capture is non-optional in every form above; the guard is for the
        // strict test tsconfig, not for a case that can happen.
        const key = match[1];
        if (key && !demanded.has(key)) demanded.set(key, file.slice(SRC.length));
      }
    }
  }

  it("names no key the catalogue does not register", () => {
    const registered = new Set(allCatalogKeys());
    const unregistered = [...demanded]
      .filter(([key]) => !registered.has(key))
      .map(([key, file]) => `${key} — asked for by src/${file}`);

    expect(
      unregistered,
      "These keys are named in src/ and registered in neither locale, so the caller gets the\n" +
        "throw's English default in every language. Register the key, or point the site at the\n" +
        "registered key it duplicates — all four of #1070's were duplicates:\n" +
        unregistered.join("\n"),
    ).toEqual([]);
  });

  it("the scan is non-vacuous — it reaches src/ and finds keys it is known to find", () => {
    // Floors well under the current counts (~700 files, ~990 distinct keys):
    // they catch the scan finding nothing because a path moved, not drift.
    expect(files.length, "the walk reached no source files").toBeGreaterThan(300);
    expect(demanded.size, "the extractor matched no keys at all").toBeGreaterThan(500);

    // A positive control for each form, so a regex that stops matching fails
    // here rather than silently emptying the rule above into a green.
    expect(demanded.has("auth.you_do_not_have_permission_to")).toBe(true); // messageKey:
    expect(demanded.has("notification.digest.subject_many")).toBe(true); // resolveMessage(
    expect(demanded.has("invoice.pdf.buyer")).toBe(true); // t(
  });
});
