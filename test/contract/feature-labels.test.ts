import { describe, expect, it } from "vitest";
import { resolveMessage } from "../../src/i18n/message-catalog.js";
import { defineCatalogue } from "../../src/i18n/catalogue.js";
import { runInComposition } from "../../src/modules/composed.js";
import { composeUnits } from "../../src/modules/composition.js";
import { defineModule } from "../../src/modules/define.js";
import { selectModules } from "../../src/modules/selection.js";
import { defineFeature } from "../../src/services/features/define.js";
import { firstPartyComposition } from "../../src/modules/first-party-units.js";
import { featureGroups, featureText } from "../../src/services/features/labels.js";
import { allFeatures } from "../../src/services/features/registry.js";

/**
 * Every word the feature catalogue shows has a message (#20 D14, D-012 G): each
 * feature names its keys, `en` is the literal, `fa` is Persian; so is every
 * group's heading.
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

describe("the features, each in the catalogue", () => {
  it(
    "every feature names its label and description keys",
    inFirstParty(() => {
      const features = allFeatures();
      expect(features.length, "no features composed").toBeGreaterThan(30);
      const wrong = features.flatMap((def) =>
        [
          [def.key, problem(def.labelKey, def.label)] as const,
          [`${def.key} description`, problem(def.descriptionKey, def.description)] as const,
        ].filter(([, why]) => why !== null),
      );
      expect(wrong).toEqual([]);
    }),
  );

  it(
    "every group of the catalogue has a heading in English and Persian",
    inFirstParty(() => {
      const wrong = featureGroups(allFeatures(), "en")
        .filter((heading) => {
          const fa = featureGroups(allFeatures(), "fa").find((g) => g.key === heading.key)!;
          return !heading.labelKey || heading.label === heading.key || !PERSIAN.test(fa.label);
        })
        .map((heading) => heading.key);
      expect(wrong).toEqual([]);
    }),
  );
});

// A module from outside the core: one feature in a group of its own, its words in its catalogue.
const LAB = defineFeature({
  key: "probe_lab",
  label: "Probe lab",
  labelKey: "probe_lab_feature.probe_lab.label",
  description: "A feature a module from outside the core declares.",
  descriptionKey: "probe_lab_feature.probe_lab.description",
  group: "probe_lab",
  defaultEnabled: true,
});
const words = (locale: "en" | "fa", label: string, description: string, heading: string) =>
  defineCatalogue({
    unit: "probe_lab",
    locale,
    messages: {
      "probe_lab_feature.probe_lab.label": label,
      "probe_lab_feature.probe_lab.description": description,
      "probe_lab_feature.group.probe_lab": heading,
    },
  });
const probe = defineModule({
  id: "probe_lab",
  label: "Probe lab",
  description: "Declares one feature, named in its own catalogue.",
  dependsOn: [],
  features: [LAB],
  contributes: {
    messages: [
      words("en", "Probe lab", "A feature a module from outside the core declares.", "Lab"),
      words("fa", "آزمایشگاه", "قابلیتی که ماژولی بیرون از هسته تعریف می‌کند.", "آزمایشگاه"),
    ],
  },
});

describe("a module's own feature", () => {
  it("is named, described and headed from the module's own catalogue", () => {
    runInComposition(composeUnits(selectModules(["content", probe]).units), () => {
      expect(featureText(LAB, "fa")).toMatchObject({
        label: "آزمایشگاه",
        labelKey: "probe_lab_feature.probe_lab.label",
      });
      expect(featureGroups(allFeatures(), "fa")).toContainEqual({
        key: "probe_lab",
        label: "آزمایشگاه",
        labelKey: "probe_lab_feature.group.probe_lab",
      });
    });
  });
});
