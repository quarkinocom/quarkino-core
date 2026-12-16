import { defineModule } from "../../../src/modules/define.js";
import {
  defineReferenceData,
  type ReferenceDataDefinition,
  type ReferenceFields,
  type ReferenceRow,
} from "../../../src/data/reference/define.js";
import type { SettingType } from "../../../src/generated/prisma/enums.js";

/**
 * Two tiny reference-data definitions, owned by a module that exists only in
 * tests (M71 T71.2). They test the ENGINE apart from what the core syncs, so
 * a change to real reference data never moves these tests.
 *
 * - `fixture.settings`: two `settings` rows. `group`, `type` and `label`
 *   converge; `value` is a default.
 * - `fixture.units`: two `units_of_measure` rows, after the settings. The
 *   ratio is a `Decimal`, declared as its string, which is the case a hash
 *   over a non-canonical serialisation would get wrong.
 *
 * `fixtureRows` is what "the code" declares. A test edits it between two
 * syncs to play a release that changed a row.
 */

export interface FixtureSetting {
  key: string;
  group: string;
  type: SettingType;
  label: string;
  value: unknown;
}
export interface FixtureUnit {
  key: string;
  concept: string;
  ratioToBase: string;
  isBase: boolean;
  name: string;
  decimals: number;
}

const INITIAL = {
  settings: [
    { key: "fixture_alpha", group: "fixture", type: "TEXT", label: "Alpha", value: "first" },
    { key: "fixture_beta", group: "fixture", type: "NUMBER", label: "Beta", value: 7 },
  ] as FixtureSetting[],
  units: [
    {
      key: "fixture_gram",
      concept: "fixture_weight",
      ratioToBase: "1",
      isBase: true,
      name: "Gram",
      decimals: 3,
    },
    {
      key: "fixture_pound",
      concept: "fixture_weight",
      ratioToBase: "453.59237",
      isBase: false,
      name: "Pound",
      decimals: 3,
    },
  ] as FixtureUnit[],
};

export const fixtureRows = structuredClone(INITIAL);

/** Put "the code" back as it shipped, between tests. */
export function resetFixtureRows(): void {
  fixtureRows.settings = structuredClone(INITIAL.settings);
  fixtureRows.units = structuredClone(INITIAL.units);
}

const rowOf = <T extends { key: string }>({ key, ...fields }: T): ReferenceRow => ({
  key,
  fields,
});

export const fixtureSettings = defineReferenceData({
  key: "fixture.settings",
  owner: "reference_fixture",
  description: "Two settings rows, for the sync engine's tests.",
  since: "0.0.0-test",
  converge: ["group", "type", "label"],
  default: ["value"],
  rows: async () => fixtureRows.settings.map(rowOf),
  store: {
    async read(tx, keys) {
      const rows = await tx.setting.findMany({ where: { key: { in: [...keys] } } });
      return new Map<string, ReferenceFields>(
        rows.map((row) => [
          row.key,
          { group: row.group, type: row.type, label: row.label, value: row.value },
        ]),
      );
    },
    async create(tx, row) {
      const fields = row.fields as Omit<FixtureSetting, "key">;
      await tx.setting.create({ data: { key: row.key, ...fields, value: fields.value as never } });
    },
    async update(tx, key, fields) {
      await tx.setting.update({ where: { key }, data: fields as never });
    },
  },
});

export const fixtureUnits = defineReferenceData({
  key: "fixture.units",
  owner: "reference_fixture",
  description: "Two units of measure, for the sync engine's tests.",
  dependsOn: ["fixture.settings"],
  since: "0.0.0-test",
  converge: ["concept", "ratioToBase", "isBase"],
  default: ["name", "decimals"],
  rows: async () => fixtureRows.units.map(rowOf),
  store: {
    async read(tx, keys) {
      const rows = await tx.unitOfMeasure.findMany({ where: { key: { in: [...keys] } } });
      return new Map<string, ReferenceFields>(
        rows.map((row) => [
          row.key,
          {
            concept: row.concept,
            ratioToBase: row.ratioToBase.toString(),
            isBase: row.isBase,
            name: row.name,
            decimals: row.decimals,
          },
        ]),
      );
    },
    async create(tx, row) {
      await tx.unitOfMeasure.create({
        data: { key: row.key, ...(row.fields as Omit<FixtureUnit, "key">) },
      });
    },
    async update(tx, key, fields) {
      await tx.unitOfMeasure.update({ where: { key }, data: fields });
    },
  },
});

/** A module contributing the given definitions: the two above by default. */
export function referenceFixtureModule(
  definitions: readonly ReferenceDataDefinition[] = [fixtureSettings, fixtureUnits],
) {
  return defineModule({
    id: "reference_fixture",
    label: "Reference fixture",
    description: "A module that exists only in the reference-data tests.",
    contributes: { referenceData: definitions },
  });
}
