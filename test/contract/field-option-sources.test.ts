import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ModuleDefinition } from "../../src/modules/types.js";

/**
 * The lists a choice field takes its options from (`fieldOptionSources`,
 * #1303), held from a module outside `src/`: a field that names a source
 * offers what the composition offers, to the validation of a write and to the
 * metadata a panel renders alike, and follows a module being switched on and
 * off with no change to the field.
 */

const { composeUnits } = await import("../../src/modules/composition.js");
const { runInComposition } = await import("../../src/modules/composed.js");
const { defineModule } = await import("../../src/modules/define.js");
const { selectModules } = await import("../../src/modules/selection.js");
const { defineLineKind } = await import("../../src/modules/commerce/public/line-kinds.js");
const { defineFieldOptionSource, getFieldOptionSource, isDefinedOptionSource } =
  await import("../../src/services/fields/option-sources.js");
const { LINE_KIND_OPTIONS_ID } = await import("../../src/services/catalog/product-kind.js");
const { validateFieldValue } = await import("../../src/services/fields/validate.js");
const { toFieldMetadata } = await import("../../src/services/fields/metadata.js");

const FIRST_PARTY = ["content", "commerce", "engagement"] as const;

/** A module outside the core: a kind of thing to sell, and a list of its own. */
const probe = defineModule({
  id: "probe_options",
  label: "Probe options",
  description: "A pass to sell, and the rooms a booking may be in.",
  dependsOn: ["commerce"],
  contributes: {
    strategies: [
      defineLineKind({
        key: "probe_pass",
        label: "Pass",
        supply: "SERVICE",
        requiresShipping: false,
        holdsStock: false,
        needsAccount: true,
        deliversDownloads: false,
      }),
    ],
    fieldOptionSources: [
      defineFieldOptionSource({
        id: "probe_options.booking.room",
        since: "1.0.0",
        description: "The rooms a booking may be in.",
        options: () => [
          { value: "north", label: "North room" },
          { value: "south", label: "South room" },
        ],
      }),
    ],
  },
});

const compose = (...extra: ModuleDefinition[]) =>
  composeUnits(selectModules([...FIRST_PARTY, ...extra] as (string | ModuleDefinition)[]).units);
const moduleOn = compose(probe);
const moduleOff = compose();
const on = <T>(run: () => T): T => runInComposition(moduleOn, run);
const off = <T>(run: () => T): T => runInComposition(moduleOff, run);

/** The product editor's field, as the shop recipe defines it. */
const kindField = (
  JSON.parse(readFileSync("src/modules/commerce/recipes/shop.recipe.json", "utf8")) as {
    steps: { key: string; data: { key: string; type: string; config: Record<string, unknown> } }[];
  }
).steps.find((step) => step.key === "field-product-kind")!.data;

const spec = (config: Record<string, unknown>, type = "select") => ({
  key: "product_kind",
  label: "Product kind",
  type,
  required: false,
  config,
});
const write = (config: Record<string, unknown>, value: unknown, type = "select") =>
  validateFieldValue(spec(config, type), value);
const offered = (config: Record<string, unknown>) =>
  (
    toFieldMetadata({ key: "product_kind", type: "SELECT", label: "Kind", required: false, config })
      .config.options as { value: string; label: string }[]
  ).map((option) => option.value);

describe("commerce.order.lineKind: the kinds a product may be", () => {
  const config = kindField.config;

  it("is what the shop recipe's product_kind field names, with no options of its own", () => {
    expect(kindField).toMatchObject({ key: "product_kind", type: "SELECT" });
    expect(config).toEqual({ optionsFrom: LINE_KIND_OPTIONS_ID });
  });

  it("offers commerce's three where no module adds one", () => {
    expect(off(() => offered(config))).toEqual(["PHYSICAL", "DIGITAL", "SERVICE"]);
    expect(off(() => write(config, "DIGITAL"))).toMatchObject({ ok: true, value: "DIGITAL" });
  });

  it("offers a module's kind while the module is on, under the name a product stores", () => {
    expect(on(() => offered(config))).toEqual(["PHYSICAL", "DIGITAL", "SERVICE", "PROBE_PASS"]);
    expect(on(() => write(config, "PROBE_PASS"))).toMatchObject({ ok: true, value: "PROBE_PASS" });
    const pass = on(
      () =>
        toFieldMetadata({ key: "k", type: "SELECT", label: "Kind", required: false, config })
          .config,
    );
    expect(pass.options).toContainEqual({ value: "PROBE_PASS", label: "Pass" });
    // Kept beside the options: a panel tells a list it may not edit from one it may.
    expect(pass.optionsFrom).toBe(LINE_KIND_OPTIONS_ID);
  });

  it("stops offering it, and refuses a write of it, the day the module is off", () => {
    expect(off(() => offered(config))).not.toContain("PROBE_PASS");
    expect(off(() => write(config, "PROBE_PASS"))).toMatchObject({
      ok: false,
      messageKey: "field.select.invalid_option",
    });
  });

  it("refuses a name no kind answers to, with the module on or off", () => {
    for (const run of [on, off]) {
      expect(run(() => write(config, "BOOKING"))).toMatchObject({ ok: false });
    }
  });
});

describe("a field that names a source", () => {
  it("offers the source's options and none of its own", () => {
    const both = { optionsFrom: LINE_KIND_OPTIONS_ID, options: [{ value: "LEFTOVER" }] };
    expect(off(() => offered(both))).toEqual(["PHYSICAL", "DIGITAL", "SERVICE"]);
    expect(off(() => write(both, "LEFTOVER"))).toMatchObject({ ok: false });
  });

  it("is a multiple choice as well as a single one", () => {
    const rooms = { optionsFrom: "probe_options.booking.room" };
    expect(on(() => write(rooms, ["north", "south"], "multiselect"))).toMatchObject({ ok: true });
    expect(on(() => write(rooms, ["north", "attic"], "multiselect"))).toMatchObject({
      ok: false,
      messageKey: "field.multiselect.invalid_option",
    });
  });

  it("offers nothing while its source's module is off, and the source is still known", () => {
    const rooms = { optionsFrom: "probe_options.booking.room" };
    expect(on(() => offered(rooms))).toEqual(["north", "south"]);
    // The module is installed and switched off: known to the process, not enabled.
    const every = selectModules([...FIRST_PARTY, probe] as (string | ModuleDefinition)[]).units;
    const known = composeUnits(
      every.filter((unit) => unit.id !== probe.id),
      every,
    );
    runInComposition(known, () => {
      expect(getFieldOptionSource("probe_options.booking.room")).toBeUndefined();
      expect(isDefinedOptionSource("probe_options.booking.room")).toBe(true);
      expect(offered(rooms)).toEqual([]);
      expect(write(rooms, "north")).toMatchObject({ ok: false });
    });
  });

  it("offers nothing for a source nobody defines", () => {
    const nowhere = { optionsFrom: "nobody.some.list" };
    expect(off(() => offered(nowhere))).toEqual([]);
    expect(off(() => write(nowhere, "x"))).toMatchObject({ ok: false });
    expect(off(() => isDefinedOptionSource("nobody.some.list"))).toBe(false);
  });

  it("keeps its own options where it names none", () => {
    const own = { options: [{ value: "red" }, { value: "blue" }] };
    expect(off(() => offered(own))).toEqual(["red", "blue"]);
    expect(off(() => write(own, "red"))).toMatchObject({ ok: true });
  });
});

describe("a source is offered by the unit that owns it", () => {
  const offering = (id: string) =>
    defineModule({
      id: "probe_squatter",
      label: "Probe squatter",
      description: "Offers a list under a name.",
      dependsOn: ["commerce"],
      contributes: {
        fieldOptionSources: [
          defineFieldOptionSource({
            id,
            since: "1.0.0",
            description: "A list.",
            options: () => [],
          }),
        ],
      },
    });

  it("stops the boot for a source named after another unit", () => {
    expect(() => compose(offering("commerce.other.list"))).toThrow(/whose id names\s+"commerce"/);
  });

  it("stops the boot for a second source under an id that is taken", () => {
    expect(() => compose(probe, offering("probe_options.booking.room"))).toThrow();
  });

  it("refuses a source with no id of the shape, no version or no options", () => {
    const good = { id: "a.b.c", since: "1.0.0", description: "x", options: () => [] };
    expect(() => defineFieldOptionSource({ ...good, id: "rooms" })).toThrow(/<unit>/);
    expect(() => defineFieldOptionSource({ ...good, since: "soon" })).toThrow(/since/);
    expect(() => defineFieldOptionSource({ ...good, description: " " })).toThrow(/description/);
    expect(() =>
      defineFieldOptionSource({ ...good, options: undefined as unknown as () => [] }),
    ).toThrow(/options/);
  });
});
