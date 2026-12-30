import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  REPO_ROOT,
  isCatalogueFile,
  readSourceWithoutComments,
  sourceFiles,
} from "./org-scope-predicates.js";

/**
 * A refusal's message names the thing it refused (#974, #962, #873).
 *
 * `{purpose}` reached an operator verbatim because one throw site of a
 * placeholder message did not bind it. That is not a typo — it is the failure
 * mode the whole `messageKey` + `params` shape has, and it is invisible to
 * TypeScript: `params` is `Record<string, string | number>`, so every key is as
 * acceptable as every other and an absent one is acceptable too.
 *
 * ## What this checks, and what the other half checks
 *
 * This is the STATIC half (§6.5 option B): a throw site's `params` cover the
 * placeholders its catalogue entry declares. It sees every site, including the
 * ones no test renders — which is precisely the population the rendered half
 * cannot reach.
 *
 * The rendered half lives in `test/helpers/contract.ts`: `expectError` refuses
 * a response whose `error.message` still contains `{…}`. That one sees only
 * keys some test renders, and it is honest about it — but it catches the case
 * this rule cannot, where the catalogue's placeholder is spelled one way and
 * the throw site's key another.
 *
 * ## Bounds, stated before the numbers are read as a result
 *
 * Textual. A `messageKey` built from a variable, or a `params` object assembled
 * above the throw, is invisible here — {@link DYNAMIC} names those and the
 * count is pinned, so one appearing silently is a failure rather than a
 * shrinking population. English is the reference catalogue: a Persian entry with
 * a placeholder English does not have is caught by the locale-parity rule next
 * door, not here.
 */

/** Every catalogue entry that interpolates, and what it interpolates: every unit's (M72 T72.6). */
function placeholdersByKey(): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const file of sourceFiles().filter((f) => isCatalogueFile(f, "en"))) {
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(
      /"([a-z0-9_]+\.[a-z0-9_]+)":\s*\n?\s*(["'`])((?:\\.|(?!\2)[\s\S])*)\2/g,
    )) {
      const names = new Set([...match[3]!.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!));
      if (names.size) out.set(match[1]!, names);
    }
  }
  return out;
}

/** The brace-balanced text of the object literal starting at `open`. */
function objectAt(source: string, open: number): string {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, i);
    }
  }
  return "";
}

/** Where the object literal that `from` opens inside of closes. */
function literalEnd(from: string): number {
  let depth = 0;
  for (let i = 0; i < from.length; i++) {
    if (from[i] === "{") depth += 1;
    else if (from[i] === "}") {
      if (depth === 0) return i;
      depth -= 1;
    }
  }
  return from.length;
}

/**
 * The property names an object literal's top level declares, shorthand
 * included, and whether any of them is a SPREAD.
 *
 * 🔴 The spread has to be detected at the top level and nowhere else. A first
 * version tested the whole body for `...`, and three sites whose VALUE is
 * `[...set].join(", ")` were reported as unreadable — a matcher finding its own
 * syntax inside a string builder.
 */
function propertyNames(body: string): { names: Set<string>; spread: boolean } {
  const names = new Set<string>();
  let depth = 0;
  let start = 0;
  const parts: string[] = [];
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (c === "{" || c === "[" || c === "(") depth += 1;
    else if (c === "}" || c === "]" || c === ")") depth -= 1;
    else if (c === "," && depth === 0) {
      parts.push(body.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(body.slice(start));
  let spread = false;
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith("...")) {
      spread = true;
      continue;
    }
    const name = trimmed.includes(":") ? trimmed.slice(0, trimmed.indexOf(":")) : trimmed;
    if (/^\w+$/.test(name.trim())) names.add(name.trim());
  }
  return { names, spread };
}

/**
 * Sites whose params cannot be read textually — a spread, or an object built
 * above the throw. Named rather than skipped, and counted, because a rule that
 * quietly stops seeing sites reports a clean instance with nothing in it.
 */
const DYNAMIC: readonly string[] = [];

/**
 * The arguments of a call, split at its own top level (#1099).
 *
 * Depth counts brackets AND quotes: a template literal's `${…}` opens a brace,
 * but a comma inside a plain `"a, b"` is inside no bracket at all, and a
 * splitter that only counts brackets cuts the call in half there.
 */
function argumentsAt(source: string, open: number): string[] {
  const parts: string[] = [];
  /*
   * 🔴 The quote a `${…}` interrupted, by the depth it opened at.
   *
   * A first version cleared the quote on `${` and never restored it, so the
   * template's own closing backtick re-OPENED a string and the comma after it
   * never split. Every call in `config-validation.ts` — whose paths are all
   * built as `` `${path}.x` `` — came back as one argument, which the rule then
   * reported as "key is not a literal": a scanner describing its own parser.
   */
  const resume: Record<number, string> = {};
  let depth = 0;
  let start = open + 1;
  let quote = "";
  for (let i = open; i < source.length; i++) {
    const c = source[i]!;
    if (quote) {
      if (c === "\\") i += 1;
      else if (c === quote) quote = "";
      else if (quote === "`" && c === "$" && source[i + 1] === "{") {
        depth += 1;
        resume[depth] = quote;
        quote = "";
        i += 1;
      }
      continue;
    }
    if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "(" || c === "{" || c === "[") depth += 1;
    else if (c === ")" || c === "}" || c === "]") {
      if (c === "}" && resume[depth] !== undefined) {
        quote = resume[depth]!;
        delete resume[depth];
        depth -= 1;
        continue;
      }
      depth -= 1;
      if (depth === 0) {
        parts.push(source.slice(start, i));
        return parts.map((part) => part.trim()).filter((part) => part !== "");
      }
    } else if (c === "," && depth === 1) {
      parts.push(source.slice(start, i));
      start = i + 1;
    }
  }
  return [];
}

/**
 * Local helpers that take a message key POSITIONALLY, by name (#1099).
 *
 * 🔴 The scan below keys on a literal `messageKey:` property, which is the
 * shape a refusal has when it is written out at the throw. Four modules now
 * funnel every refusal through a local `refuse(field, messageKey, params?)` —
 * and the moment one does, all of its sites leave this rule's population
 * without leaving a gap anybody can see. `content-relations.config.ts` took 57
 * sites out in a single commit, and `checked > 100` stayed true throughout.
 *
 * A helper is recognised from its DECLARATION — second parameter named
 * `messageKey` — rather than from a list of names, so a fifth module written
 * the same way is covered on the day it lands instead of on the day somebody
 * remembers this file.
 */
function keyedHelpers(source: string): string[] {
  const names = new Set<string>();
  for (const match of source.matchAll(
    /function\s+(\w+)\s*\(\s*\w+\s*:\s*string\s*,\s*messageKey\s*:\s*string/g,
  )) {
    names.add(match[1]!);
  }
  return [...names];
}

/**
 * Every module that funnels its refusals through a keyed helper, by name.
 *
 * Members and not a count, for the reason M62b recorded: a count that moves
 * tells you it moved and nothing else, and the interesting direction is a
 * module LEAVING the list — which is what a rename looks like, and a rename is
 * exactly when the helper-call half quietly stops seeing a file's sites.
 */
const KEYED_HELPER_MODULES: readonly string[] = [
  "src/models/content/content-relations.config.ts",
  // #222: a route that is the instance's refuses with the words of its own area.
  "src/plugins/instance-guard.ts",
  "src/services/content/config-validation.ts",
  "src/services/content/content-type-admin.service.ts",
  "src/services/media/upload-policy.ts",
  // M81 T81.17: every refusal of a draft names the field it is about, so the
  // service refuses through one helper that takes the field first.
  "src/services/notifications/broadcasts/broadcast.service.ts",
];

describe("a message's parameters are bound where it is thrown (#974)", () => {
  const NEEDS = placeholdersByKey();

  it("the modules that take the key positionally are the ones on record (#1099)", () => {
    const declaring = sourceFiles()
      .filter((file) => !isCatalogueFile(file))
      .map((file) => (file.startsWith(REPO_ROOT) ? file.slice(REPO_ROOT.length + 1) : file))
      .filter((rel) => !rel.startsWith("src/i18n/"))
      .filter((rel) => keyedHelpers(readSourceWithoutComments(rel)).length > 0)
      .sort();
    expect(
      declaring,
      "a module refuses through a local `refuse(field, messageKey, …)` helper. Its throw sites " +
        "carry no literal `messageKey:` property, so the scan below reads them through the " +
        "helper — add the file here so a later rename is visible rather than silent (#1099).",
    ).toEqual([...KEYED_HELPER_MODULES].sort());
  });

  it("the catalogue derivation found something", () => {
    expect(NEEDS.size, "no catalogue entry interpolates anything").toBeGreaterThan(100);
    // Every unit's catalogue, not only the kernel's: the kernel alone clears
    // the floor above, so a walk that lost the modules' trees (M72 T72.6)
    // would pass it. One known placeholder message per module says it did not.
    const known = [
      "config.engagement_flag_not_boolean",
      "ugc.rating_out_of_range",
      "cart.sale_not_started",
    ];
    expect(
      known.filter((key) => !NEEDS.has(key)),
      "these were not derived",
    ).toEqual([]);
  });

  /**
   * The second place a message is rendered: `details.fields` (#1099).
   *
   * 🔴 The error handler localises each `details.fields` VALUE as a message key
   * — with the ERROR's params, the ones written for the one-line banner. So a
   * field whose reason interpolates something the banner never mentions reaches
   * the panel with the brace in it, beside the input, while `error.message` is
   * clean. Six sites were shipping exactly that, `currency.not_found` on four
   * different writes among them: `Currency “{code}” was not found.`
   *
   * Neither existing half saw it. This one scanned `messageKey:` properties and
   * a field map has none; the rendered half in `test/helpers/contract.ts`
   * checked `error.message` and stopped there. It now checks the map too, and
   * this is its static twin — it reaches the sites nothing renders.
   *
   * **Bound:** a fields argument that is a variable rather than an object
   * literal is invisible here, which is most collector-style refusals. Those
   * are the rendered half's population.
   */
  // The control-byte rule (#1099) that stood here reads every tracked file
  // now, not only the sources this rule reads: `text-files.test.ts`.

  it("🔴 every message key used as a details.fields value binds its placeholders", () => {
    const offenders: string[] = [];
    let checked = 0;
    for (const file of sourceFiles().filter((f) => !isCatalogueFile(f))) {
      const rel = file.startsWith(REPO_ROOT) ? file.slice(REPO_ROOT.length + 1) : file;
      if (rel.startsWith("src/i18n/")) continue;
      const source = readSourceWithoutComments(rel);
      for (const call of source.matchAll(/new ValidationError\s*\(/g)) {
        const args = argumentsAt(source, call.index! + call[0].length - 1);
        const map = args[0] ?? "";
        const init = args[1] ?? "";
        const at = init.indexOf("params:");
        const { names: given, spread } = propertyNames(
          at === -1 ? "" : objectAt(init, init.indexOf("{", at)),
        );
        if (spread) continue;
        // A field's message takes the error's `terms` too (`errorHandler.plugin.ts`, #362).
        const words = init.indexOf("terms:");
        if (words !== -1) {
          for (const name of propertyNames(objectAt(init, init.indexOf("{", words))).names) {
            given.add(name);
          }
        }
        for (const value of map.matchAll(/:\s*"([a-z0-9_]+\.[a-z0-9_]+)"/g)) {
          const needs = NEEDS.get(value[1]!);
          if (!needs) continue;
          checked += 1;
          const missing = [...needs].filter((name) => !given.has(name));
          if (missing.length) {
            offenders.push(`${rel} :: fields → ${value[1]!} — never binds ${missing.join(", ")}`);
          }
        }
      }
    }
    expect(checked, "no field-map value naming a placeholder message was found").toBeGreaterThan(5);
    expect(
      offenders,
      "a `details.fields` value names a message that interpolates something the error's own " +
        "`params` never bind, so the panel shows the brace beside the input (#1099). Bind it at " +
        "the throw, or use a key that interpolates nothing:\n  " +
        offenders.join("\n  "),
    ).toEqual([]);
  });

  it("🔴 every throw of a placeholder message binds every placeholder", () => {
    const offenders: string[] = [];
    let checked = 0;
    const dynamic: string[] = [];
    for (const file of sourceFiles().filter((f) => !isCatalogueFile(f))) {
      const rel = file.startsWith(REPO_ROOT) ? file.slice(REPO_ROOT.length + 1) : file;
      if (rel.startsWith("src/i18n/")) continue;
      const source = readSourceWithoutComments(rel);
      for (const match of source.matchAll(/messageKey:\s*"([a-z0-9_]+\.[a-z0-9_]+)"/g)) {
        const key = match[1]!;
        const needs = NEEDS.get(key);
        if (!needs) continue;
        checked += 1;
        // `params:` belongs to the same object literal, so it is the next one
        // after this property and before the literal closes.
        const after = source.slice(match.index, match.index + 600);
        // `...namedInRefusal({ filter }, { reason })` binds both of its objects' names: the
        // placeholder is the property, its words the label (src/i18n/filter-labels.ts).
        const labelled = after.slice(0, literalEnd(after)).indexOf("...namedInRefusal(");
        if (labelled !== -1) {
          const bound = new Set<string>();
          for (const arg of argumentsAt(after, after.indexOf("(", labelled))) {
            if (!arg.startsWith("{")) continue;
            for (const name of propertyNames(objectAt(arg, 0)).names) bound.add(name);
          }
          const missing = [...needs].filter((name) => !bound.has(name));
          if (missing.length)
            offenders.push(`${rel} :: ${key} — never binds ${missing.join(", ")}`);
          continue;
        }
        const at = after.indexOf("params:");
        const body = at === -1 ? "" : objectAt(after, after.indexOf("{", at));
        const { names: given, spread } = propertyNames(body);
        if (spread) {
          dynamic.push(`${rel} :: ${key}`);
          continue;
        }
        // `terms:` binds too: placeholders named by a catalogue key, resolved in
        // the reader's language where the error is rendered (#221, #358).
        const words = after.slice(0, literalEnd(after)).indexOf("terms:");
        if (words !== -1) {
          const { names } = propertyNames(objectAt(after, after.indexOf("{", words)));
          for (const name of names) given.add(name);
        }
        const missing = [...needs].filter((name) => !given.has(name));
        if (missing.length) offenders.push(`${rel} :: ${key} — never binds ${missing.join(", ")}`);
      }
      for (const helper of keyedHelpers(source)) {
        for (const call of source.matchAll(new RegExp(`\\b${helper}\\s*\\(`, "g"))) {
          const at = call.index!;
          // The declaration matches the call pattern too.
          if (/function\s+$/.test(source.slice(Math.max(0, at - 16), at))) continue;
          const args = argumentsAt(source, at + call[0].length - 1);
          const named = args[1]?.match(/^"([a-z0-9_]+\.[a-z0-9_]+)"$/);
          if (!named) {
            dynamic.push(`${rel} :: ${helper}() key is not a literal`);
            continue;
          }
          const needs = NEEDS.get(named[1]!);
          if (!needs) continue;
          checked += 1;
          const third = args[2] === "undefined" ? "" : (args[2] ?? "");
          if (third !== "" && !third.startsWith("{")) {
            dynamic.push(`${rel} :: ${named[1]!}`);
            continue;
          }
          const { names: given, spread } = propertyNames(
            third === "" ? "" : objectAt(third, third.indexOf("{")),
          );
          if (spread) {
            dynamic.push(`${rel} :: ${named[1]!}`);
            continue;
          }
          // A helper that takes `terms` takes them after `params` (#362).
          if (args[3]?.startsWith("{")) {
            for (const name of propertyNames(objectAt(args[3], 0)).names) given.add(name);
          }
          const missing = [...needs].filter((name) => !given.has(name));
          if (missing.length) {
            offenders.push(`${rel} :: ${named[1]!} — never binds ${missing.join(", ")}`);
          }
        }
      }
    }
    expect(checked, "no throw of a placeholder message was found at all").toBeGreaterThan(100);
    expect(dynamic.sort(), "a site's params are assembled elsewhere; name it in DYNAMIC").toEqual(
      [...DYNAMIC].sort(),
    );
    expect(
      offenders,
      "a refusal interpolates a placeholder its throw site never binds, so the operator is shown " +
        "the brace (#974). Bind it, or take the placeholder out of the catalogue entry:\n  " +
        offenders.join("\n  "),
    ).toEqual([]);
  });
});
