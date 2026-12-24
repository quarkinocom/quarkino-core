import { describe, expect, it } from "vitest";
import { buildImportGraph } from "../../scripts/test-impacted.js";
import {
  buildCatalogueTable,
  catalogueParity,
  defineCatalogue,
  namespaceOf,
  type MessageCatalogue,
} from "../../src/i18n/catalogue.js";
import { catalogKeys, keyExists, resolveMessage } from "../../src/i18n/message-catalog.js";
import { isKnownLocale, knownLocaleCodes, type LocaleMeta } from "../../src/i18n/locales.js";
import { runInComposition } from "../../src/modules/composed.js";
import { composeUnits } from "../../src/modules/composition.js";
import { selectModules } from "../../src/modules/selection.js";
import { defineModule } from "../../src/modules/define.js";
import type { CompositionUnit } from "../../src/modules/types.js";
import {
  isCatalogueFile,
  readSource,
  sourceFiles,
} from "../endpoint/_meta/org-scope-predicates.js";
import { composeFirstParty, firstPartyI18n } from "../helpers/composition.js";

// The messages are the units' (M76 D76.4): this file resolves them with no app.
await composeFirstParty();

// What the core ships: the first-party units' catalogues (M76 D76.4).
const { catalogues: FIRST_PARTY_CATALOGUES, messages: firstPartyMessages } = await firstPartyI18n();

/**
 * The `locales` and `messages` slots (M72 T72.6): the kernel's languages and
 * each unit's catalogues, composed, and a disabled module's words absent.
 *
 * The directory an operator adds is `test/integration/i18n-locales-directory.test.ts`.
 */

const everything = selectModules("all");
const withoutCommerce = selectModules(["content", "engagement"]);

const catalogueOf = (unit: string, locale: string) =>
  FIRST_PARTY_CATALOGUES.find((c) => c.unit === unit && c.locale === locale)!;

describe("the first-party catalogues, composed (AC1)", () => {
  const composition = composeUnits(everything.units);

  it("each unit contributes its own catalogues, in en and fa, and the kernel the two locales", () => {
    const owned = composition.slot<MessageCatalogue>("messages").owned;
    expect(owned.map(({ owner, entry }) => `${owner}:${entry.unit}/${entry.locale}`)).toEqual([
      "kernel:kernel/en",
      "kernel:kernel/fa",
      "content:content/en",
      "content:content/fa",
      "wallet:wallet/en",
      "wallet:wallet/fa",
      "payments:payments/en",
      "payments:payments/fa",
      "commerce:commerce/en",
      "commerce:commerce/fa",
      "engagement:engagement/en",
      "engagement:engagement/fa",
      // Opt-in (M81 T81.16): composed by "all", which is every module the core knows.
      "chat_bots:chat_bots/en",
      "chat_bots:chat_bots/fa",
      "helpdesk:helpdesk/en",
      "helpdesk:helpdesk/fa",
    ]);
    const locales = composition.slot<LocaleMeta>("locales").owned;
    expect(locales.map(({ owner, entry }) => `${owner}:${entry.code}`)).toEqual([
      "kernel:en",
      "kernel:fa",
    ]);
  });

  it("every message resolves inside the composition exactly as outside it", () => {
    const differences: string[] = [];
    for (const locale of ["en", "fa"]) {
      const authored = firstPartyMessages(locale);
      const composed = runInComposition(composition, () => catalogKeys(locale)).sort();
      expect(composed).toEqual(Object.keys(authored).sort());
      const paramsOf = (message: string) =>
        Object.fromEntries(
          [...message.matchAll(/\{(\w+)\}/g)].map(([, name]) => [name!, `<${name}>`]),
        );
      // Outside any composition: every first-party catalogue, as before T72.6.
      const outside = new Map(
        Object.entries(authored).map(([key, message]) => [
          key,
          resolveMessage(key, locale, { params: paramsOf(message) }),
        ]),
      );
      runInComposition(composition, () => {
        for (const [key, message] of Object.entries(authored)) {
          const inside = resolveMessage(key, locale, { params: paramsOf(message) });
          if (inside !== outside.get(key)) differences.push(`${locale}:${key} differs`);
          if (inside === key) differences.push(`${locale}:${key} resolved to its key`);
        }
      });
    }
    expect(differences).toEqual([]);
    // Non-vacuity: the authored population is the whole of every unit's.
    expect(Object.keys(firstPartyMessages("en")).length).toBeGreaterThan(1900);
  });

  it("each unit's fa catalogue is its en catalogue's keys, unit by unit", () => {
    expect(catalogueParity(FIRST_PARTY_CATALOGUES, ["en", "fa"])).toEqual([]);
  });
});

describe("a disabled module's words are not loaded (AC4)", () => {
  const composition = composeUnits(withoutCommerce.units);
  const commerceKeys = Object.keys(catalogueOf("commerce", "en").messages);
  // The wallet and payments are off here too: nothing named them, and
  // commerce, which brings them, is off.
  const walletKeys = Object.keys(catalogueOf("wallet", "en").messages);
  const paymentsKeys = Object.keys(catalogueOf("payments", "en").messages);
  // And `chat_bots`, which is opt-in and was not named (M81 T81.16).
  const chatBotsKeys = Object.keys(catalogueOf("chat_bots", "en").messages);
  // And the helpdesk, opt-in too (#182).
  const helpdeskKeys = Object.keys(catalogueOf("helpdesk", "en").messages);

  it("its catalogues are not composed, so none of its keys is present, in any locale", () => {
    const units = composition.slot<MessageCatalogue>("messages").entries.map((c) => c.unit);
    expect([...new Set(units)]).toEqual(["kernel", "content", "engagement"]);
    expect(commerceKeys.length).toBeGreaterThan(400);
    runInComposition(composition, () => {
      for (const locale of ["en", "fa"]) {
        const present = new Set(catalogKeys(locale));
        expect(commerceKeys.filter((key) => present.has(key))).toEqual([]);
        expect(keyExists("order.not_found", locale)).toBe(false);
      }
      // What asks for one anyway is answered by the throw's own English, never
      // by the key.
      expect(resolveMessage("order.not_found", "fa", { fallback: "Order not found." })).toBe(
        "Order not found.",
      );
      // The kernel's words are all still there.
      expect(catalogKeys("en").length).toBe(
        Object.keys(firstPartyMessages("en")).length -
          commerceKeys.length -
          walletKeys.length -
          paymentsKeys.length -
          chatBotsKeys.length -
          helpdeskKeys.length,
      );
    });
  });

  it("the kernel's catalogue uses no namespace a module's does", () => {
    const { namespaces } = buildCatalogueTable(FIRST_PARTY_CATALOGUES);
    const kernel = new Set(
      Object.keys(catalogueOf("kernel", "en").messages).map((key) => namespaceOf(key)),
    );
    const modules = [...namespaces].filter(([, unit]) => unit !== "kernel").map(([ns]) => ns);
    expect(modules.filter((namespace) => kernel.has(namespace))).toEqual([]);
    // The namespaces moved in this task, each to the unit whose code raises it.
    for (const [namespace, unit] of [
      ["order", "commerce"],
      // Back to the kernel in M76 T76.2, with the currencies (IDEA-76.4).
      ["currency", "kernel"],
      ["money", "kernel"],
      ["ip_block", "kernel"],
      ["outbound", "kernel"],
      ["assist", "content"],
      ["entry", "content"],
      ["redirect", "content"],
      ["case", "engagement"],
    ] as const) {
      expect(namespaces.get(namespace), namespace).toBe(unit);
    }
  });

  /**
   * What the kernel's own code names. The kernel's manifest files, the route
   * plugins and definitions they import, and what those import: the code that
   * answers a kernel route or runs a kernel job, as far as it reaches before it
   * calls into a service. A module key named here is one the kernel can ask for
   * with that module disabled, and it is answered in English.
   *
   * The ones on record are kernel code that reaches a module's service, which
   * is M76 T76.2's to invert (the kernel imports no module). Named, so a new
   * one fails and a paid-down one fails until it is taken off: the content
   * entries the kernel's translation routes and worker read went with #1288.
   */
  const ON_RECORD: Readonly<Record<string, string>> = {};

  it("the kernel's own code names no module's key beyond the ones on record", () => {
    const { namespaces } = buildCatalogueTable(FIRST_PARTY_CATALOGUES);
    const files = sourceFiles().filter((file) => !isCatalogueFile(file));
    const graph = buildImportGraph(files);
    const KERNEL = "src/modules/kernel/";
    const OTHER_UNIT = /^src\/modules\/(?!kernel\/)[a-z_]+\//;
    const reached = new Set<string>();
    let frontier = files.filter((file) => file.startsWith(KERNEL));
    for (let depth = 0; depth <= 2 && frontier.length > 0; depth += 1) {
      const next: string[] = [];
      for (const file of frontier) {
        if (reached.has(file) || OTHER_UNIT.test(file) || isCatalogueFile(file)) continue;
        reached.add(file);
        next.push(...(graph.get(file) ?? []));
      }
      frontier = next;
    }
    const FORMS = [
      /messageKey\s*[:=]\s*"([A-Za-z0-9_.]+)"/g,
      /resolveMessage\(\s*"([A-Za-z0-9_.]+)"/g,
      /\bt\(\s*"([A-Za-z0-9_.]+)"/g,
      /(?:label|description|title|reason)Key\s*[:=]\s*"([A-Za-z0-9_.]+)"/g,
    ];
    const named = new Map<string, string>();
    for (const file of reached) {
      const source = readSource(file);
      for (const form of FORMS) {
        for (const [, key] of source.matchAll(form)) {
          const owner = namespaces.get(namespaceOf(key!));
          if (owner && owner !== "kernel" && !named.has(key!)) named.set(key!, file);
        }
      }
    }
    expect(
      [...named.keys()].sort(),
      [...named].map(([key, file]) => `${key} — named by ${file}`).join("\n"),
    ).toEqual(Object.keys(ON_RECORD).sort());
    // Non-vacuity: the walk left the manifests and reached the services, and
    // it saw kernel keys it is known to find.
    expect(reached.size).toBeGreaterThan(300);
    expect([...reached].some((file) => file.startsWith("src/services/"))).toBe(true);
  });
});

describe("a module's messages folder holds catalogues and nothing else", () => {
  // No layer guard walks `src/modules/<id>/messages/`, and the message rules
  // read it as declarations, not code: a file there that imported anything
  // would be code hidden from both.
  const files = sourceFiles().filter((file) => /^src\/modules\/[a-z_]+\/messages\//.test(file));

  it("a domain file imports nothing and exports one catalogue object", () => {
    const domainFiles = files.filter((file) => !file.endsWith("/index.ts"));
    expect(domainFiles.length).toBeGreaterThan(50);
    const offenders = domainFiles.filter((file) => {
      const source = readSource(file);
      return /^import\s/m.test(source) || source.match(/^export /gm)?.length !== 1;
    });
    expect(offenders).toEqual([]);
  });

  it("an index imports its own locale files and the two catalogue helpers, no more", () => {
    const indexes = files.filter((file) => file.endsWith("/index.ts"));
    expect(indexes.sort()).toEqual([
      "src/modules/chat_bots/messages/index.ts",
      "src/modules/commerce/messages/index.ts",
      "src/modules/content/messages/index.ts",
      "src/modules/engagement/messages/index.ts",
      "src/modules/helpdesk/messages/index.ts",
      "src/modules/payments/messages/index.ts",
      "src/modules/wallet/messages/index.ts",
    ]);
    for (const file of indexes) {
      const specifiers = [...readSource(file).matchAll(/from "([^"]+)"/g)].map(([, s]) => s!);
      const foreign = specifiers.filter(
        (specifier) =>
          !/^\.\/(?:en|fa)\/[a-z-]+\.js$/.test(specifier) &&
          !["../../../i18n/catalogue.js", "../../../i18n/merge-catalog.js"].includes(specifier),
      );
      expect(foreign, file).toEqual([]);
    }
  });
});

describe("the slots refuse what would make a language silently wrong", () => {
  const kernelOnly = everything.units.slice(0, 1);
  const unit = (id: string, contributes: CompositionUnit["contributes"]) =>
    defineModule({ id, label: id, description: id, contributes });
  const de: LocaleMeta = { code: "de", name: "German", nativeName: "Deutsch", direction: "ltr" };

  it("a catalogue in a locale no unit brings, naming the unit and the locale", () => {
    const units = [
      ...kernelOnly,
      unit("words", {
        messages: [defineCatalogue({ unit: "words", locale: "de", messages: { "words.x": "x" } })],
      }),
    ];
    expect(() => composeUnits(units)).toThrow(
      /"words" contributes "words\/de" to messages, which its registry refuses: it is in "de", which no unit composed here brings/,
    );
  });

  it("a locale two units bring, naming both", () => {
    const units = [...kernelOnly, unit("words", { locales: [{ ...de, code: "fa" }] })];
    expect(() => composeUnits(units)).toThrow(
      /"fa" is contributed to locales twice: by "kernel" and by "words"/,
    );
  });

  it("a namespace two units use, naming both and the key", () => {
    const units = [
      ...kernelOnly,
      unit("words", {
        messages: [
          defineCatalogue({ unit: "words", locale: "en", messages: { "user.not_found": "x" } }),
        ],
      }),
    ];
    expect(() => composeUnits(units)).toThrow(
      /The message namespace "user" is used by "kernel" and by "words" \("user.not_found"\)/,
    );
  });

  it("a catalogue for a unit that is not composed", () => {
    const units = [
      ...kernelOnly,
      unit("words", {
        messages: [defineCatalogue({ unit: "ghost", locale: "en", messages: { "ghost.x": "x" } })],
      }),
    ];
    expect(() => composeUnits(units)).toThrow(/translates a unit that is not composed here/);
  });

  it("a composition without the baseline locale", () => {
    const { contributes, ...rest } = everything.units[0]!;
    const noEnglish = {
      ...rest,
      contributes: { ...contributes, locales: [contributes.locales![1]!] },
    };
    expect(() => composeUnits([noEnglish, unit("words", {})])).toThrow(
      /"en", the baseline every catalogue is complete in, is not among them/,
    );
  });

  it("a malformed catalogue, naming the key", () => {
    expect(() =>
      defineCatalogue({ unit: "words", locale: "en", messages: { "words.x": " " } }),
    ).toThrow(/The "words" catalogue in "en": "words.x" is blank/);
    expect(() =>
      defineCatalogue({ unit: "words", locale: "en", messages: { "bad key": "x" } }),
    ).toThrow(/"bad key" is not a message key/);
    expect(() =>
      defineCatalogue({ unit: "words", locale: "en", messages: { "words.x": 3 as never } }),
    ).toThrow(/"words.x" is a number/);
    expect(() => defineCatalogue({ unit: "Words", locale: "en", messages: {} })).toThrow(
      /names its unit by the unit's snake_case id/,
    );
  });

  it("a module's own language: known where it is enabled, and nowhere else", () => {
    const withGerman = unit("german", { locales: [de] });
    const composition = composeUnits([...kernelOnly, withGerman]);
    expect(runInComposition(composition, () => isKnownLocale("de"))).toBe(true);
    expect(runInComposition(composition, () => knownLocaleCodes())).toEqual(["en", "fa", "de"]);
    expect(isKnownLocale("de")).toBe(false);
  });
});
