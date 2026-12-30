import { describe, expect, it } from "vitest";
import { resolveMessage } from "../../src/i18n/message-catalog.js";
import { runInComposition } from "../../src/modules/composed.js";
import { firstPartyComposition } from "../../src/modules/first-party-units.js";
import { allWidgets } from "../../src/services/dashboard/widgets/registry.js";
import { widgetCategories } from "../../src/services/dashboard/widgets/categories.js";
import { localiseWidgetData } from "../../src/services/dashboard/widgets/labels.js";
import { filterProblems } from "../helpers/filter-words.js";

/**
 * Every word the dashboard's registries show has a message (#20 D14, D-012 G).
 *
 * Per registry, the ADR asks two things of each core entry: it names its key,
 * and that key is in `en`, saying what the literal says. Persian is asserted
 * here too, as the sidebar's test does, because a key that falls back to the
 * English literal in `fa` passes the parity test's shape and still shows an
 * operator English. A module from outside the core may name no key; then its
 * literal is shown (`dashboard-labels.test.ts`, L2 of the catalogue).
 */

const PERSIAN = /[\u0600-\u06FF]/;

/** The widgets, headings and catalogues are the modules'; a test that builds no app composes them. */
const inFirstParty = (fn: () => void) => () => runInComposition(firstPartyComposition(), fn);

/** What is wrong with one key: absent, not the literal in en, or not Persian in fa. */
function problem(key: string | undefined, literal: string): string | null {
  if (!key) return "names no key";
  const en = resolveMessage(key, "en", { fallback: "" });
  if (en !== literal) return `${key} is "${en}" in en, the literal is "${literal}"`;
  const fa = resolveMessage(key, "fa", { fallback: "" });
  if (!PERSIAN.test(fa)) return `${key} has no Persian message`;
  return null;
}

describe("the dashboard's widgets, each in the catalogue", () => {
  it(
    "every widget names a title key that is its title in en and Persian in fa",
    inFirstParty(() => {
      const widgets = allWidgets();
      expect(widgets.length, "no widgets composed: the test proves nothing").toBeGreaterThan(20);
      const wrong = widgets
        .map((def) => [def.key, problem(def.titleKey, def.title)] as const)
        .filter(([, why]) => why !== null);
      expect(wrong).toEqual([]);
    }),
  );

  it(
    "every widget with a description names its key, held to the same rule",
    inFirstParty(() => {
      const wrong = allWidgets()
        .filter((def) => def.description !== undefined)
        .map((def) => [def.key, problem(def.descriptionKey, def.description!)] as const)
        .filter(([, why]) => why !== null);
      expect(wrong).toEqual([]);
    }),
  );

  it(
    "every setting of a widget names its messages, and every value it allows has a word",
    inFirstParty(() => {
      const settings = allWidgets().flatMap((def) =>
        Object.entries(def.configSchema?.properties ?? {}).map(
          ([key, setting]) => [`${def.key} setting ${key}`, setting] as const,
        ),
      );
      expect(settings.length, "no widget has a setting: the test proves nothing").toBeGreaterThan(
        0,
      );
      expect(settings.flatMap(([where, one]) => filterProblems(where, one, problem))).toEqual([]);
    }),
  );

  it(
    "every heading of the picker names a label key, held to the same rule",
    inFirstParty(() => {
      const categories = widgetCategories();
      expect(categories.length).toBeGreaterThanOrEqual(15);
      const wrong = categories
        .map((category) => [category.key, problem(category.labelKey, category.label)] as const)
        .filter(([, why]) => why !== null);
      expect(wrong).toEqual([]);
    }),
  );
});

describe("a tile's fixed row labels", () => {
  it(
    "a row that names its key is put in the reader's language; one that does not is left",
    inFirstParty(() => {
      const data = {
        kind: "list" as const,
        items: [
          { label: "Total", labelKey: "dashboard_widget.users_totals.item.total", value: 3 },
          { label: "Alice", value: 1 },
        ],
      };
      const fa = localiseWidgetData(data, "fa");
      expect(fa).toEqual({
        kind: "list",
        items: [
          { label: "کل", labelKey: "dashboard_widget.users_totals.item.total", value: 3 },
          { label: "Alice", value: 1 },
        ],
      });
      expect(data.items[0]!.label, "the cached payload is never changed in place").toBe("Total");
    }),
  );
});
