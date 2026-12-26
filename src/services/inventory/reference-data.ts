import { Prisma } from "../../generated/prisma/client.js";
import {
  defineReferenceData,
  type ReferenceFields,
  type ReferenceRow,
} from "../../data/reference/define.js";
import { tableStore } from "../../data/reference/stores.js";
import { whereForOrg } from "../authz/scope.js";
import { ROOT_ORGANIZATION_ID } from "../organization/constants.js";
import { PIECE_UNIT_KEY } from "./constants.js";
import { STOCK_REASONS } from "./reason-registry.js";

/**
 * Inventory's reference data (M71 T71.4): the units stock is counted in, the
 * reasons a movement is recorded under, each organisation's default stock
 * location, and the instance's starting costing policy.
 */

const SINCE = "1.0.0";

/**
 * Units of measure (M38 T38.1a).
 *
 * Two concepts ship, and the split is the point.
 *
 * `count` holds a single unit, `piece`, declaring ZERO decimals. It is the base
 * of its own concept, it is what every pre-M38 product is counted in, and its
 * indivisibility is what makes a one-of-one shop behave exactly as it did
 * before this milestone — with no configuration, and no way to express half a
 * chair by accident.
 *
 * `weight` is the worked example the breakdown asked for, and it earns its
 * place by proving the arithmetic rather than decorating the table: `lb` is
 * 453.59237 g exactly, which is precisely the ratio a float would round and the
 * reason `ratio_to_base` is `DECIMAL(24,12)`.
 *
 * The concept, the ratio and which unit is the base converge: they are the
 * arithmetic, and a conversion that disagreed with the code would miscount
 * stock. The name, the decimals and the order are the operator's.
 */

export interface SeedUnit {
  concept: string;
  key: string;
  name: string;
  ratioToBase: string;
  decimals: number;
  isBase?: boolean;
  sortOrder: number;
}

export const SEEDED_UNITS: readonly SeedUnit[] = [
  {
    concept: "count",
    key: PIECE_UNIT_KEY,
    name: "Piece",
    ratioToBase: "1",
    decimals: 0,
    isBase: true,
    sortOrder: 0,
  },
  // Base of the weight concept: grams, so every other weight unit's ratio is a
  // whole-gram-or-better decimal rather than a fraction of a kilogram.
  {
    concept: "weight",
    key: "g",
    name: "Gram",
    ratioToBase: "1",
    decimals: 0,
    isBase: true,
    sortOrder: 0,
  },
  {
    concept: "weight",
    key: "kg",
    name: "Kilogram",
    ratioToBase: "1000",
    decimals: 3,
    sortOrder: 1,
  },
  {
    concept: "weight",
    key: "lb",
    name: "Pound",
    ratioToBase: "453.59237",
    decimals: 3,
    sortOrder: 2,
  },
];

const UNIT_FIELDS = ["concept", "ratioToBase", "isBase", "name", "decimals", "sortOrder"];

export const unitsOfMeasure = defineReferenceData({
  key: "inventory.units",
  owner: "commerce",
  description:
    "The units stock is counted in: the piece, and the weight concept's gram, kilogram and pound.",
  since: SINCE,
  converge: ["concept", "ratioToBase", "isBase"],
  default: ["name", "decimals", "sortOrder"],
  rows: () =>
    SEEDED_UNITS.map((unit) => ({
      key: unit.key,
      fields: {
        concept: unit.concept,
        ratioToBase: unit.ratioToBase,
        isBase: unit.isBase === true,
        name: unit.name,
        decimals: unit.decimals,
        sortOrder: unit.sortOrder,
      },
    })),
  store: tableStore({
    table: (tx) => tx.unitOfMeasure,
    keyColumn: "key",
    fields: UNIT_FIELDS,
    // A ratio is compared as the decimal it is, never as a float: `453.59237`
    // is the reason the column is DECIMAL(24,12).
    toFields: (row) => ({
      ...Object.fromEntries(UNIT_FIELDS.map((field) => [field, row[field]])),
      ratioToBase: new Prisma.Decimal(String(row.ratioToBase)).toString(),
    }),
  }),
});

/**
 * The reason vocabulary (M38 T38.3a), from the code registry, so the reasons
 * a write path names always exist. `opening_balance` among them, which a
 * migration also wrote on the databases it ran against.
 *
 * The kind and `isSystem` converge: the kind is what a movement under the
 * reason does, and `isSystem` is what stops a reason checkout depends on from
 * being deleted. The wording, the switch and the order are the operator's.
 */
export const stockReasons = defineReferenceData({
  key: "inventory.stock-reasons",
  owner: "commerce",
  description: "The reasons a stock movement is recorded under.",
  since: SINCE,
  converge: ["kind", "isSystem"],
  default: ["name", "isActive", "sortOrder"],
  rows: () =>
    STOCK_REASONS.map((reason, index) => ({
      key: reason.key,
      fields: {
        kind: reason.kind,
        isSystem: reason.isSystem,
        name: reason.name,
        isActive: true,
        sortOrder: index,
      },
    })),
  store: tableStore({
    table: (tx) => tx.stockReason,
    keyColumn: "key",
    fields: ["kind", "isSystem", "name", "isActive", "sortOrder"],
  }),
});

/** The location every organisation has, whoever writes it: an install, or its creation. */
export const DEFAULT_STOCK_LOCATION = {
  key: "default",
  name: "Default location",
  isDefault: true,
} as const;

/** `<organisation id>:<location key>`: a location is its organisation's. */
const locationKey = (organizationId: string, key: string) => `${organizationId}:${key}`;

/**
 * One default stock location per organisation (D38.3).
 *
 * Every organisation's, because a movement needs a location and the ledger
 * falls back to the default one. The migration wrote them for the
 * organisations that existed then; this writes them for every one since, and
 * an operator who deleted one is not given it back.
 */
export const stockLocations = defineReferenceData({
  key: "inventory.stock-locations",
  owner: "commerce",
  description: "Each organisation's default stock location.",
  since: SINCE,
  converge: ["isDefault"],
  default: ["name"],
  rows: async (_context, tx) => {
    const organizations = await tx.organization.findMany({ select: { id: true } });
    const ids = organizations.length > 0 ? organizations.map((o) => o.id) : [ROOT_ORGANIZATION_ID];
    return ids.map((id): ReferenceRow => ({
      key: locationKey(id, DEFAULT_STOCK_LOCATION.key),
      fields: { isDefault: DEFAULT_STOCK_LOCATION.isDefault, name: DEFAULT_STOCK_LOCATION.name },
    }));
  },
  store: {
    async read(tx, keys) {
      const wanted = keys.map((key) => {
        const [organizationId, locationKeyPart] = key.split(":") as [string, string];
        return { organizationId, key: locationKeyPart };
      });
      // Every organisation's, on purpose: the install gives each one its default.
      const rows = await tx.stockLocation.findMany({ where: { OR: wanted } });
      return new Map<string, ReferenceFields>(
        rows.map((row) => [
          locationKey(row.organizationId, row.key),
          { isDefault: row.isDefault, name: row.name },
        ]),
      );
    },
    async create(tx, row) {
      const [organizationId, key] = row.key.split(":") as [string, string];
      await tx.stockLocation.create({
        data: {
          organizationId,
          key,
          name: row.fields.name as string,
          isDefault: row.fields.isDefault as boolean,
        },
      });
    },
    async update(tx, rowKey, fields) {
      const [organizationId, key] = rowKey.split(":") as [string, string];
      await tx.stockLocation.update({
        where: { organizationId_key: { organizationId, key } },
        data: fields,
      });
    },
  },
});

/** The instant the starting policy applies from: the beginning, so every movement has an answer. */
const BEGINNING = new Date("1970-01-01T00:00:00.000Z");

/**
 * The instance's starting costing policy (D67.1): weighted average, the
 * safest answer for an instance that has not decided. Only a migration wrote
 * it until now, so a database built any other way resolved through the code's
 * fallback instead of a row; the sync makes the row an install's, like the
 * migration did. The method and the note are the operator's.
 */
export const costingPolicy = defineReferenceData({
  key: "inventory.costing-policy",
  owner: "commerce",
  description: "The instance's starting costing policy: weighted average, from the beginning.",
  since: SINCE,
  converge: [],
  default: ["method", "note"],
  rows: () => [
    {
      key: "icp_root_default",
      fields: {
        method: "WEIGHTED_AVERAGE",
        note: "The default (D67.1): the safest answer for an instance that has not yet decided.",
      },
    },
  ],
  store: {
    async read(tx, keys) {
      const rows = await tx.inventoryCostingPolicy.findMany({
        where: { ...whereForOrg("own_org", ROOT_ORGANIZATION_ID), effectiveFrom: BEGINNING },
      });
      return new Map<string, ReferenceFields>(
        rows
          .filter(() => keys.includes("icp_root_default"))
          .map((row) => ["icp_root_default", { method: row.method, note: row.note }]),
      );
    },
    async create(tx, row) {
      await tx.inventoryCostingPolicy.create({
        data: {
          id: row.key,
          organizationId: ROOT_ORGANIZATION_ID,
          effectiveFrom: BEGINNING,
          method: row.fields.method as "WEIGHTED_AVERAGE",
          note: row.fields.note as string,
        },
      });
    },
    async update(tx, _key, fields) {
      await tx.inventoryCostingPolicy.update({
        where: {
          organizationId_effectiveFrom: {
            organizationId: ROOT_ORGANIZATION_ID,
            effectiveFrom: BEGINNING,
          },
        },
        data: fields,
      });
    },
  },
});

export const INVENTORY_REFERENCE_DATA = [
  unitsOfMeasure,
  stockReasons,
  stockLocations,
  costingPolicy,
];
