import {
  defineReferenceData,
  type ReferenceFields,
  type ReferenceStore,
  type ReferenceTx,
} from "../../data/reference/define.js";
import { tableStore } from "../../data/reference/stores.js";
import type { ContentFieldType } from "../../generated/prisma/enums.js";
import { currencyDefaults } from "../../lib/money/currency-defaults.js";
import { PRODUCT_TYPE_KEY } from "./product-type-key.js";

/**
 * The `product` content type's minimum: what commerce reads from a product to
 * sell it (M71 T71.4, D-003).
 *
 * Five fields, each read by name in the code: the price and the price it is
 * compared against (`price-resolver.ts`, and the catalog's price filters and
 * indexes), availability (the cart and the reservation projection), the
 * featured flag (the `featured` sort and filter), and the featured image (the
 * listing). Everything else a catalogue has, its brands, collections, facets
 * and copy, is the `shop` recipe's (T71.9): a catalogue is a shop's, not the
 * software's.
 *
 * Each field keeps the position the full catalogue gives it, so a shop that
 * applies the recipe gets back exactly the form it had.
 */

export interface ProductFieldSpec {
  key: string;
  label: string;
  type: ContentFieldType;
  config?: Record<string, unknown>;
  /** Its place in the product form. */
  sortOrder: number;
  required: boolean;
}

/**
 * A price is a whole number of minor units the database indexes as an `int`:
 * nine digits at most (`src/repositories/catalog/price-key.ts`, #1130).
 */
const PRICE_MINOR_UNITS = { integer: true, max: 999_999_999 };

const AVAILABILITY = ["in_stock", "reserved", "sold"];

/** The minimum, labelled for the instance's base currency. */
export function productFieldSpecs(baseCurrency: string): ProductFieldSpec[] {
  const { code, minorUnit } = currencyDefaults(baseCurrency);
  // The key says cents whatever the currency: it is what the code reads. The
  // label says what an operator types, and a rial has no cents.
  const unit = minorUnit > 0 ? `${code} cents` : code;
  return [
    {
      key: "price_cents",
      label: `Price (${unit})`,
      type: "NUMBER",
      config: PRICE_MINOR_UNITS,
      sortOrder: 2,
      required: true,
    },
    {
      key: "compare_at_cents",
      label: `Original price (${unit})`,
      type: "NUMBER",
      config: PRICE_MINOR_UNITS,
      sortOrder: 3,
      required: false,
    },
    {
      key: "availability",
      label: "Availability",
      type: "SELECT",
      config: { options: AVAILABILITY.map((value) => ({ value })) },
      sortOrder: 4,
      required: false,
    },
    { key: "featured", label: "Featured", type: "BOOLEAN", sortOrder: 6, required: false },
    {
      key: "featured_image",
      label: "Featured image",
      type: "IMAGE",
      sortOrder: 24,
      required: false,
    },
  ];
}

export const productFields = defineReferenceData({
  key: "catalog.product-fields",
  owner: "commerce",
  description:
    "The five product fields commerce reads by name: price, compare-at price, availability, featured, featured image.",
  since: "1.0.0",
  // The type is what the code parses the value as; the words and the limits
  // are the operator's.
  converge: ["type"],
  default: ["label", "config"],
  rows: (context) =>
    productFieldSpecs(context.baseCurrency).map((spec) => ({
      key: spec.key,
      fields: { type: spec.type, label: spec.label, config: spec.config ?? null },
    })),
  store: tableStore({
    table: (tx) => tx.contentFieldDefinition,
    keyColumn: "key",
    fields: ["type", "label", "config"],
  }),
});

interface Link {
  key: string;
  sortOrder: number;
  required: boolean;
}

/**
 * The product type, and its links to the minimum's fields. A link to any
 * other field, a recipe's or an operator's, is not this definition's and is
 * never read or touched.
 */
function productTypeStore(fieldKeys: readonly string[]): ReferenceStore {
  const ours = new Set(fieldKeys);
  const link = async (tx: ReferenceTx, contentTypeId: string, links: readonly Link[]) => {
    const definitions = await tx.contentFieldDefinition.findMany({
      where: { key: { in: links.map((l) => l.key) } },
    });
    const idOf = new Map(definitions.map((definition) => [definition.key, definition.id]));
    for (const { key, sortOrder, required } of links) {
      const fieldId = idOf.get(key);
      if (!fieldId) throw new Error(`The product type names a field that does not exist: ${key}`);
      await tx.contentTypeField.upsert({
        where: { contentTypeId_fieldId: { contentTypeId, fieldId } },
        update: { sortOrder, required },
        create: { contentTypeId, fieldId, sortOrder, required },
      });
    }
  };
  return {
    async read(tx, keys) {
      const types = await tx.contentType.findMany({
        where: { key: { in: [...keys] } },
        include: { fields: { orderBy: { sortOrder: "asc" }, include: { field: true } } },
      });
      return new Map<string, ReferenceFields>(
        types.map((type) => [
          type.key,
          {
            kind: type.kind,
            isRoutable: type.isRoutable,
            name: type.name,
            fields: type.fields
              .filter((l) => ours.has(l.field.key))
              .map((l) => ({ key: l.field.key, sortOrder: l.sortOrder, required: l.required })),
          },
        ]),
      );
    },
    async create(tx, row) {
      const type = await tx.contentType.create({
        data: {
          key: row.key,
          name: row.fields.name as string,
          kind: row.fields.kind as "COLLECTION",
          isRoutable: row.fields.isRoutable as boolean,
        },
      });
      await link(tx, type.id, row.fields.fields as Link[]);
    },
    async update(tx, key, fields) {
      const { fields: links, ...columns } = fields;
      const type = await tx.contentType.update({ where: { key }, data: columns });
      if (links) await link(tx, type.id, links as Link[]);
    },
  };
}

export const productType = defineReferenceData({
  key: "catalog.product-type",
  owner: "commerce",
  description: "The `product` content type, with the fields commerce reads.",
  dependsOn: ["catalog.product-fields"],
  since: "1.0.0",
  // A product is an entry in a routable collection: the storefront's product
  // pages and the sitemap rest on both.
  converge: ["kind", "isRoutable"],
  default: ["name", "fields"],
  rows: (context) => [
    {
      key: PRODUCT_TYPE_KEY,
      fields: {
        kind: "COLLECTION",
        isRoutable: true,
        name: "Product",
        fields: productFieldSpecs(context.baseCurrency).map(({ key, sortOrder, required }) => ({
          key,
          sortOrder,
          required,
        })),
      },
    },
  ],
  store: productTypeStore(productFieldSpecs("EUR").map((spec) => spec.key)),
});
