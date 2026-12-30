import { describe, expect, it } from "vitest";
import { resolveMessage } from "../../src/i18n/message-catalog.js";
import { EntryStatus, UserStatus } from "../../src/generated/prisma/enums.js";
import { runInComposition } from "../../src/modules/composed.js";
import { firstPartyComposition } from "../../src/modules/first-party-units.js";
import { redirectListQuerySchema } from "../../src/models/seo/redirect.schemas.js";
import { MOVEMENT_KINDS } from "../../src/services/inventory/movement-kinds.js";
import { allExporters } from "../../src/services/export/registry.js";
import { allImporters } from "../../src/services/import/registry.js";
import { filterProblems } from "../helpers/filter-words.js";

/**
 * Every word the transfer catalogues show has a message (#20 D14, D-012 G).
 *
 * The rule the sidebar, the dashboard and the reports are held to: each core
 * entry names its key, the key's `en` message is the literal, and its `fa`
 * message is Persian. An exporter is its label, its description, each static
 * column and each filter; an importer is its own label and description, and inherits
 * its columns, keys included, from the exporter it pairs with.
 */

const PERSIAN = /[\u0600-\u06FF]/;

const inFirstParty = (fn: () => void) => () => runInComposition(firstPartyComposition(), fn);

function problem(key: string | undefined, literal: string): string | null {
  if (!key) return "names no key";
  const en = resolveMessage(key, "en", { fallback: "" });
  if (en !== literal) return `${key} is "${en}" in en, the literal is "${literal}"`;
  if (!PERSIAN.test(resolveMessage(key, "fa", { fallback: "" })))
    return `${key} has no Persian message`;
  return null;
}

type Entry = { label: string; labelKey?: string; description?: string; descriptionKey?: string };

const own = (where: string, def: Entry) =>
  [
    [where, problem(def.labelKey, def.label)] as const,
    ...(def.description === undefined
      ? []
      : [[`${where} description`, problem(def.descriptionKey, def.description)] as const]),
  ].filter(([, why]) => why !== null);

describe("the transfer catalogues, each entry", () => {
  it(
    "every exporter names its label and description keys, and every column its label key",
    inFirstParty(() => {
      const exporters = allExporters();
      expect(exporters.length, "no exporters composed: the test proves nothing").toBeGreaterThan(9);
      const wrong = exporters.flatMap((def) => [
        ...own(`exporter ${def.key}`, def),
        ...def.columns
          .map((c) => [`${def.key} column ${c.key}`, problem(c.labelKey, c.label)] as const)
          .filter(([, why]) => why !== null),
      ]);
      expect(wrong).toEqual([]);
    }),
  );

  it(
    "every exporter's filter names its messages, and every value an `enum` allows has a word",
    inFirstParty(() => {
      const filters = allExporters().flatMap((def) =>
        Object.entries(def.filterSchema.properties).map(
          ([key, filter]) => [`exporter ${def.key} filter ${key}`, filter] as const,
        ),
      );
      expect(filters.length, "no filters composed: the test proves nothing").toBeGreaterThan(20);
      expect(filters.flatMap(([where, filter]) => filterProblems(where, filter, problem))).toEqual(
        [],
      );
    }),
  );

  it(
    "a filter whose values are a closed list offers exactly that list",
    inFirstParty(() => {
      const offered = (exporter: string, filter: string) =>
        allExporters()
          .find((def) => def.key === exporter)!
          .filterSchema.properties[filter]!.options!.map((option) => option.value)
          .sort();
      const listed = (values: readonly string[]) => [...values].sort();
      const redirects = redirectListQuerySchema.properties;
      expect(offered("people.customers", "status")).toEqual(listed(Object.values(UserStatus)));
      expect(offered("content.entries", "status")).toEqual(listed(Object.values(EntryStatus)));
      expect(offered("seo.redirects", "provenance")).toEqual(listed(redirects.provenance.enum));
      expect(offered("seo.redirects", "matchKind")).toEqual(listed(redirects.matchKind.enum));
      expect(offered("inventory.stock_movements", "kind")).toEqual(
        listed(MOVEMENT_KINDS.map((kind) => kind.key)),
      );
    }),
  );

  it(
    "every importer names its own keys, and its columns carry the exporter's keys",
    inFirstParty(() => {
      const importers = allImporters();
      expect(importers.length, "no importers composed").toBeGreaterThan(5);
      const exporters = new Map(allExporters().map((def) => [def.key, def]));
      const wrong = importers.flatMap((def) => {
        const pair = new Map(exporters.get(def.exporterKey)!.columns.map((c) => [c.key, c]));
        return [
          ...own(`importer ${def.key}`, def),
          ...def.columns
            .filter((c) => c.labelKey !== pair.get(c.key)?.labelKey)
            .map((c) => [`${def.key} column ${c.key}`, `labelKey ${c.labelKey} is not inherited`]),
        ];
      });
      expect(wrong).toEqual([]);
    }),
  );
});
