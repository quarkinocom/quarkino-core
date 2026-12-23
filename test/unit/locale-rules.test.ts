import { describe, expect, it } from "vitest";
import { catalogueCoverage, defineCatalogue } from "../../src/i18n/catalogue.js";
import { localePairProblem } from "../../src/services/i18n/locale-rules.js";

/** D-012 D and A: the rule both language doors ask, and the coverage the list answers. */
describe("localePairProblem", () => {
  it("accepts a default that is one of the enabled known languages", () => {
    expect(localePairProblem(["en", "fa"], "fa")).toBeNull();
    expect(localePairProblem(["fa"], "fa")).toBeNull();
  });

  it("names the field and the key of each problem, the set before the default", () => {
    expect(localePairProblem([], "en")).toEqual({
      field: "enabled",
      messageKey: "settings.locales_empty",
    });
    expect(localePairProblem(["en", "xx"], "xx")).toEqual({
      field: "enabled",
      messageKey: "settings.locales_unknown",
      params: { codes: "xx" },
    });
    expect(localePairProblem(["en"], "zz")).toMatchObject({
      field: "default",
      messageKey: "settings.locales_unknown",
    });
    expect(localePairProblem(["en"], "fa")).toEqual({
      field: "default",
      messageKey: "locale.default_not_enabled",
      params: { locale: "fa" },
    });
  });
});

describe("catalogueCoverage", () => {
  const catalogues = [
    defineCatalogue({ unit: "kernel", locale: "en", messages: { "a.x": "A", "a.y": "B" } }),
    defineCatalogue({ unit: "kernel", locale: "de", messages: { "a.x": "A!", "a.z": "?" } }),
    defineCatalogue({ unit: "shop", locale: "en", messages: { "s.x": "S" } }),
  ];

  it("counts the baseline's keys a locale has, per unit; an extra key is not counted", () => {
    const [en, de, fr] = catalogueCoverage(catalogues, ["en", "de", "fr"]);
    expect(en).toEqual({
      locale: "en",
      keys: 3,
      translated: 3,
      units: [
        { unit: "kernel", keys: 2, translated: 2 },
        { unit: "shop", keys: 1, translated: 1 },
      ],
    });
    expect(de).toMatchObject({ keys: 3, translated: 1 });
    expect(fr).toMatchObject({ keys: 3, translated: 0 });
  });
});
