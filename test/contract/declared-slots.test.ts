import { describe, expect, it } from "vitest";
import {
  composeUnits,
  SLOT_SPECS,
  slotCatalogue,
  slotSpecOf,
} from "../../src/modules/composition.js";
import { SLOT_CATALOGUE } from "../../src/modules/contributions.js";
import { declareSlot, type DeclaredSlot } from "../../src/modules/declared-slots.js";
import { defineModule } from "../../src/modules/define.js";
import { firstPartyComposition, FIRST_PARTY_UNITS } from "../../src/modules/first-party-units.js";

/**
 * A module declares the slots of its own domain (M76 T76.2, D76.8).
 *
 * The kernel declares its own slots in `SLOT_SPECS`; a module declares its
 * domain's in `contributes.slots`, beside the entry types it adds to
 * `Contributions` by module augmentation, so the kernel names none of them. A
 * declared slot is composed after every kernel slot where its unit is
 * composed, holds nothing where its unit is known and off, and a contribution
 * to a slot no known unit declares stops the boot. The fixture module fills
 * `slots` from outside the core (`extension-slots.test.ts`).
 */

interface ProbeThing {
  readonly key: string;
}

declare module "../../src/modules/contributions.js" {
  interface Contributions {
    /** A slot this file declares, to hold the mechanism to its rules. */
    readonly probeThings?: readonly ProbeThing[];
  }
}

const probeThings = (over: Partial<DeclaredSlot<ProbeThing>> = {}) =>
  declareSlot<ProbeThing>({
    slot: "probeThings",
    keyOf: (entry) => entry.key,
    validate: (entry) => {
      if (!entry.key.startsWith("probe.")) throw new Error(`"${entry.key}" is not a probe key.`);
    },
    info: {
      definedIn: "test/contract/declared-slots.test.ts",
      entry: "ProbeThing",
      task: "M76 T76.2",
      contractTest: "test/contract/declared-slots.test.ts",
    },
    ...over,
  });

// The real kernel: its languages and models are what any composition needs.
const KERNEL = FIRST_PARTY_UNITS[0]!;
const owner = defineModule({
  id: "probe_owner",
  label: "Probe owner",
  description: "Declares the probe slot and fills it.",
  contributes: { slots: [probeThings()], probeThings: [{ key: "probe.own" }] },
});
const filler = defineModule({
  id: "probe_filler",
  label: "Probe filler",
  description: "Fills the probe slot it depends on.",
  dependsOn: ["probe_owner"],
  contributes: { probeThings: [{ key: "probe.other" }] },
});

describe("a declared slot is composed where its unit is (D76.8)", () => {
  it("holds the declaring unit's entries and every other unit's, in unit order", () => {
    const composed = composeUnits([KERNEL, owner, filler]).slot<ProbeThing>("probeThings");
    expect(composed.owned.map(({ owner: by, entry }) => `${by}:${entry.key}`)).toEqual([
      "probe_owner:probe.own",
      "probe_filler:probe.other",
    ]);
  });

  it("holds each entry to the declared slot's own validation, naming the unit and the key", () => {
    const bad = defineModule({
      id: "probe_bad",
      label: "Probe bad",
      description: "Fills the probe slot with a key it refuses.",
      contributes: { probeThings: [{ key: "nope" }] },
    });
    expect(() => composeUnits([KERNEL, owner, bad])).toThrow(
      '"probe_bad" contributes "nope" to probeThings, which its registry refuses: "nope" is not a probe key.',
    );
  });

  it("holds nothing where its unit is known and not composed, and leaves a contribution out", () => {
    // The filler runs, the owner is known and off: the slot is there, empty,
    // as a disabled module's entries are left out everywhere. The known units'
    // composition, which the process builds beside it, holds the entry.
    const other = defineModule({
      id: "probe_other",
      label: "Probe other",
      description: "Fills the probe slot without depending on its owner.",
      contributes: { probeThings: [{ key: "probe.other" }] },
    });
    const composition = composeUnits([KERNEL, other], [KERNEL, owner, other]);
    expect(composition.slot("probeThings").entries).toEqual([]);
    expect(
      composition.known!.slot<ProbeThing>("probeThings").entries.map((entry) => entry.key),
    ).toEqual(["probe.own", "probe.other"]);
  });
});

describe("what a declaration may not do (D76.8, fail closed)", () => {
  it("refuses a contribution to a slot no known unit declares, naming the unit and the slot", () => {
    expect(() => composeUnits([KERNEL, filler])).toThrow(
      '"probe_filler" contributes to "probeThings", which no unit known here declares.',
    );
  });

  it("refuses one slot declared by two units, and a slot named as the kernel's", () => {
    const twin = defineModule({
      id: "probe_twin",
      label: "Probe twin",
      description: "Declares the probe slot again.",
      contributes: { slots: [probeThings()] },
    });
    expect(() => composeUnits([KERNEL, owner, twin])).toThrow(
      '"probeThings" is contributed to slots twice: by "probe_owner" and by "probe_twin".',
    );
    const usurper = defineModule({
      id: "probe_usurper",
      label: "Probe usurper",
      description: "Declares a slot the kernel declares.",
      contributes: {
        slots: [probeThings({ slot: "reports" as "probeThings" })],
      },
    });
    expect(() => composeUnits([KERNEL, usurper])).toThrow(
      /"probe_usurper" contributes "reports" to slots, which its registry refuses: it declares "reports", which is the kernel's/,
    );
  });

  it("refuses the same where the second declaring unit is known and off", () => {
    // A unit left off is not composed, so its `slots` never reach the kernel
    // slot's own check: the declared slots are read from every known unit.
    const twin = defineModule({
      id: "probe_twin",
      label: "Probe twin",
      description: "Declares the probe slot again, and is off.",
      contributes: { slots: [probeThings()] },
    });
    expect(() => composeUnits([KERNEL, owner], [KERNEL, owner, twin])).toThrow(
      'The slot "probeThings" is declared by "probe_twin" and by "probe_owner". A slot has one owner.',
    );
    const usurper = defineModule({
      id: "probe_usurper",
      label: "Probe usurper",
      description: "Declares a slot the kernel declares, and is off.",
      contributes: { slots: [probeThings({ slot: "reports" as "probeThings" })] },
    });
    expect(() => composeUnits([KERNEL], [KERNEL, usurper])).toThrow(
      'The slot "reports" is declared by "probe_usurper" and by the kernel. A slot has one owner.',
    );
  });

  it("refuses a declaration with a name that is not one camelCase word, or no contract test", () => {
    expect(() => probeThings({ slot: "probe-things" as "probeThings" })).toThrow(
      'A declared slot\'s name is one camelCase word: "probe-things".',
    );
    expect(() =>
      probeThings({
        info: {
          definedIn: "x.ts",
          entry: "ProbeThing",
          task: "M76 T76.2",
        },
      }),
    ).toThrow('The slot "probeThings" names no contract test.');
  });
});

describe("the catalogue is the kernel's slots and the ones the known units declare", () => {
  it("lists the kernel's rows first, then each declared slot with the unit that declares it", () => {
    const composition = composeUnits([KERNEL, owner]);
    const catalogue = slotCatalogue(composition);
    expect(catalogue.slice(0, SLOT_CATALOGUE.length).map((row) => row.slot)).toEqual(
      SLOT_CATALOGUE.map((row) => row.slot),
    );
    expect(catalogue.at(-1)).toMatchObject({
      slot: "probeThings",
      declaredBy: "probe_owner",
      status: "open",
      entry: "ProbeThing",
    });
    expect(slotSpecOf(composition, "probeThings")?.slot).toBe("probeThings");
    expect(slotSpecOf(composition, "reports")).toBe(SLOT_SPECS.reports);
    expect(slotSpecOf(composition, "nobodys")).toBeUndefined();
  });

  it("names a known module's slots where the module is off", () => {
    const composition = composeUnits([KERNEL], [KERNEL, owner]);
    expect(slotCatalogue(composition).map((row) => row.slot)).toContain("probeThings");
  });
});

describe("the first-party modules declare their domains' slots, and the kernel none of them", () => {
  // By member, per slot: which unit declares which slot is the design, and a
  // slot moved back into the kernel, or to the other module, must fail here.
  const declared = (id: string) =>
    (FIRST_PARTY_UNITS.find((unit) => unit.id === id)?.contributes.slots ?? []).map(
      (slot) => slot.slot,
    );

  it("content declares the assistant's actions, content filters and the sitemap", () => {
    expect(declared("content")).toEqual(["assistActions", "contentFilters", "sitemap"]);
  });

  it("payments declare the gateways (M81 T81.7)", () => {
    expect(declared("payments")).toEqual(["paymentProviders"]);
  });

  it("commerce declares sale panels, the order and claim effects, and its providers", () => {
    expect(declared("commerce")).toEqual([
      "salePanels",
      "orderEffects",
      "claimEffects",
      "shippingProviders",
      "shippingRules",
      "couponRules",
    ]);
  });

  it("the kernel and engagement declare none, and no declared slot has a kernel spec", () => {
    expect(declared("kernel")).toEqual([]);
    expect(declared("engagement")).toEqual([]);
    for (const slot of [...declared("content"), ...declared("commerce")]) {
      expect(Object.hasOwn(SLOT_SPECS, slot), slot).toBe(false);
      expect(
        SLOT_CATALOGUE.some((row) => row.slot === slot),
        slot,
      ).toBe(false);
    }
  });

  it("catalogues every first-party slot once, with its declaring unit", () => {
    const catalogue = slotCatalogue(firstPartyComposition());
    const slots = catalogue.map((row) => row.slot);
    expect(new Set(slots).size).toBe(slots.length);
    expect(catalogue.filter((row) => row.declaredBy === "content").map((row) => row.slot)).toEqual(
      declared("content"),
    );
    expect(catalogue.filter((row) => row.declaredBy === "commerce").map((row) => row.slot)).toEqual(
      declared("commerce"),
    );
  });
});
