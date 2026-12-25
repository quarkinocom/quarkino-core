import { prisma } from "../../database/prisma.js";
import {
  defineRecordSpec,
  defineStepKind,
  fieldsOf,
  type RecordSpec,
  type StepKind,
} from "../../recipes/define.js";
import { foreign, without } from "../../recipes/records.js";
import { RecipeStepError } from "../../recipes/refs.js";
import { textIn } from "../../recipes/localized-text.js";
import { removeAllEntityTranslations, writeEntityTranslations } from "../i18n/translation-store.js";
import { shippingMethodTranslatable } from "./commerce.translatables.js";
import type { Placeholder } from "../../recipes/types.js";
import {
  attachFields,
  contentTypeIdOf,
  createEntryStep,
  findEntryStep,
  type FieldAttachment,
} from "../../modules/content/public/recipe-steps.js";
import { systemAccessFor } from "../authz/admin-access.js";
import { whereForOrg } from "../authz/scope.js";
import {
  deleteEntryPriceForAdmin,
  saveEntryPriceForAdmin,
} from "../catalog/entry-price-admin.service.js";
import { PRODUCT_TYPE_KEY } from "../catalog/product-type-key.js";
import { ROOT_ORGANIZATION_ID } from "../organization/constants.js";
import {
  createShippingMethod,
  createShippingRate,
  createShippingZone,
  deleteShippingMethod,
  deleteShippingRate,
  deleteShippingZone,
} from "../shipping/shipping-admin.service.js";
import {
  createTaxRateForAdmin,
  createTaxZoneRow,
  removeTaxRate,
  removeTaxZone,
} from "./tax/tax-admin.service.js";

/**
 * Commerce's recipe kinds (M71 T71.8; M76 D76.9): fields on the product type,
 * the product, and the shipping and tax a shop needs to sell it, contributed
 * by the commerce module with how a recipe's rows of each are read back and
 * taken back. A product is an entry, so it is written through content's entry
 * step (`createEntryStep`, content's public entry), which commerce depends on.
 */

export interface ProductTypeData {
  fields: FieldAttachment[];
}

export interface ProductData {
  slug: string;
  title: string;
  locale?: string;
  status?: "DRAFT" | "PUBLISHED";
  data: Record<string, unknown>;
  seo?: Record<string, unknown>;
  terms?: string[];
  prices?: Array<{
    currency: string;
    amountMinor: number | Placeholder;
    compareAtMinor?: number | Placeholder;
    priceList?: string;
  }>;
}

export interface ShippingMethodData {
  key: string;
  title: string;
  courier?: string;
  description?: string;
  deliveryType?: "HOME_DELIVERY" | "PRIVATE_PICKUP" | "DIGITAL";
  taxClass?: string;
  enabled?: boolean;
  sortOrder?: number;
}

export interface ShippingZoneData {
  /** The zone's own key (#222); left out, it is written from the name. */
  key?: string;
  name: string;
  countryCodes?: string[];
  regionCodes?: string[];
  postcodePatterns?: string[];
  matchesUnion?: boolean;
  sortOrder?: number;
  rates?: Array<{ method: string; amountMinor: number | Placeholder; currency?: string }>;
}

export interface TaxPresetData {
  zone: string;
  name: string;
  countryCodes?: string[];
  isDefault?: boolean;
  rates: Array<{ class: string; name: string; percent: number | Placeholder }>;
}

const access = () => systemAccessFor(ROOT_ORGANIZATION_ID);

/** A tax preset's rate is one component; its key is the same in every preset. */
const PRESET_COMPONENT = "tax";

export const productTypeKind = defineStepKind<ProductTypeData>({
  kind: "productType",
  schema: {
    description: "Fields added to the `product` type, after the minimum the instance already has.",
    type: "object",
    required: ["fields"],
    additionalProperties: false,
    properties: {
      fields: {
        type: "array",
        minItems: 1,
        maxItems: 200,
        items: {
          $ref: "#/$defs/content.fieldAttachment",
        },
      },
    },
  },
  fields: fieldsOf<ProductTypeData>()(["fields"]),
  creates: ["ContentTypeField"],
  changes: [],
  async find({ fields }) {
    // A field already on the type is somebody else's attachment.
    const held = await prisma.contentTypeField.findFirst({
      where: {
        contentType: { key: PRODUCT_TYPE_KEY },
        field: { key: { in: fields.map((field) => field.field) } },
      },
      select: { id: true },
    });
    return held ? { model: "ContentTypeField", id: held.id } : null;
  },
  async apply({ fields }, context) {
    const typeId = await contentTypeIdOf(PRODUCT_TYPE_KEY);
    // The minimum's fields hold the positions the full catalogue gives them
    // (reference data, T71.4). A recipe's fill the free positions around
    // them, in the recipe's order, so the form reads as the catalogue laid it
    // out rather than with the minimum bunched at the top.
    const held = await prisma.contentTypeField.findMany({
      where: { contentTypeId: typeId },
      select: { sortOrder: true },
    });
    const taken = new Set(held.map((row) => row.sortOrder));
    const positions: number[] = [];
    for (let at = 0; positions.length < fields.length; at++) {
      if (!taken.has(at)) positions.push(at);
    }
    await attachFields(typeId, fields, context, positions);
  },
});

async function priceListIdOf(key: string): Promise<string> {
  const list = await prisma.priceList.findUnique({ where: { key }, select: { id: true } });
  if (!list) throw new RecipeStepError(`no price list "${key}"`);
  return list.id;
}

export const productKind = defineStepKind<ProductData>({
  kind: "product",
  schema: {
    description:
      "An entry of the `product` type, with its base price in `data.price_cents`, and any per-currency prices.",
    type: "object",
    required: ["slug", "title", "data"],
    additionalProperties: false,
    properties: {
      slug: {
        $ref: "#/$defs/slug",
      },
      title: {
        $ref: "#/$defs/text",
      },
      locale: {
        $ref: "#/$defs/locale",
      },
      status: {
        enum: ["DRAFT", "PUBLISHED"],
      },
      data: {
        $ref: "#/$defs/object",
      },
      seo: {
        $ref: "#/$defs/object",
      },
      terms: {
        type: "array",
        maxItems: 100,
        uniqueItems: true,
        items: {
          $ref: "#/$defs/content.termRef",
        },
      },
      prices: {
        type: "array",
        maxItems: 20,
        items: {
          type: "object",
          required: ["currency", "amountMinor"],
          additionalProperties: false,
          properties: {
            currency: {
              $ref: "#/$defs/currency",
            },
            amountMinor: {
              $ref: "#/$defs/amountMinor",
            },
            compareAtMinor: {
              $ref: "#/$defs/amountMinor",
            },
            priceList: {
              $ref: "#/$defs/key",
            },
          },
        },
      },
    },
  },
  fields: fieldsOf<ProductData>()([
    "slug",
    "title",
    "locale",
    "status",
    "data",
    "seo",
    "terms",
    "prices",
  ]),
  creates: ["Entry", "EntryPrice"],
  changes: [],
  find: (data) => findEntryStep(PRODUCT_TYPE_KEY, data),
  async apply({ prices, ...data }, context) {
    const entryId = await createEntryStep(PRODUCT_TYPE_KEY, data, context);
    for (const price of prices ?? []) {
      const saved = await saveEntryPriceForAdmin(
        entryId,
        {
          currencyCode: price.currency,
          amountMinor: Number(price.amountMinor),
          ...(price.compareAtMinor !== undefined
            ? { compareAtMinor: Number(price.compareAtMinor) }
            : {}),
          ...(price.priceList ? { priceListId: await priceListIdOf(price.priceList) } : {}),
        },
        access(),
      );
      context.created("EntryPrice", saved.id);
    }
  },
});

export const shippingMethodKind = defineStepKind<ShippingMethodData>({
  kind: "shippingMethod",
  schema: {
    description: "A way to ship, which zones then price.",
    type: "object",
    required: ["key", "title"],
    additionalProperties: false,
    properties: {
      key: {
        type: "string",
        pattern: "^[a-z0-9][a-z0-9_-]*$",
        maxLength: 60,
      },
      title: {
        $ref: "#/$defs/text",
      },
      courier: {
        $ref: "#/$defs/text",
      },
      description: {
        type: "string",
        maxLength: 2000,
      },
      deliveryType: {
        enum: ["HOME_DELIVERY", "PRIVATE_PICKUP", "DIGITAL"],
      },
      taxClass: {
        $ref: "#/$defs/key",
      },
      enabled: {
        type: "boolean",
      },
      sortOrder: {
        type: "integer",
        minimum: 0,
      },
    },
  },
  fields: fieldsOf<ShippingMethodData>()([
    "key",
    "title",
    "courier",
    "description",
    "deliveryType",
    "taxClass",
    "enabled",
    "sortOrder",
  ]),
  creates: ["ShippingMethod"],
  changes: [],
  async find({ key }) {
    const row = await prisma.shippingMethod.findUnique({ where: { key }, select: { id: true } });
    return row ? { model: "ShippingMethod", id: row.id } : null;
  },
  async apply({ taxClass, ...data }, context) {
    const created = await createShippingMethod({ ...data, taxClassKey: taxClass });
    context.created("ShippingMethod", created.id);
    // The row holds the default language's title; every other enabled language
    // the recipe gave words for, or English for one it did not, is a
    // translation (#305), so a shop with two languages opens with both.
    const title = context.texts("/title");
    if (!title) return;
    const { default: fallback, enabled } = context.languages;
    const others = enabled.filter((locale) => locale !== fallback);
    await writeEntityTranslations(
      shippingMethodTranslatable.type,
      created.id,
      others.map((locale) => ({
        entityType: shippingMethodTranslatable.type,
        entityId: created.id,
        field: "title",
        locale,
        value: textIn(title, locale),
      })),
    );
  },
});

export const shippingZoneKind = defineStepKind<ShippingZoneData>({
  kind: "shippingZone",
  schema: {
    description:
      "Where a customer is, and what each method costs there. With a `key`, a zone that already holds it is left as it is.",
    type: "object",
    required: ["name"],
    additionalProperties: false,
    properties: {
      key: {
        description: "The zone's own key. Left out, it is written from the name.",
        type: "string",
        pattern: "^[a-z0-9][a-z0-9_-]*$",
        maxLength: 64,
      },
      // The shop's own words, in several languages if the recipe gives them (#305).
      name: {
        $ref: "#/$defs/text",
      },
      countryCodes: {
        type: "array",
        maxItems: 300,
        items: {
          $ref: "#/$defs/country",
        },
      },
      regionCodes: {
        type: "array",
        maxItems: 300,
        items: {
          type: "string",
          maxLength: 20,
        },
      },
      postcodePatterns: {
        type: "array",
        maxItems: 300,
        items: {
          type: "string",
          maxLength: 40,
        },
      },
      matchesUnion: {
        type: "boolean",
      },
      sortOrder: {
        type: "integer",
        minimum: 0,
      },
      rates: {
        type: "array",
        maxItems: 50,
        items: {
          type: "object",
          required: ["method", "amountMinor"],
          additionalProperties: false,
          properties: {
            method: {
              type: "string",
              pattern: "^[a-z0-9][a-z0-9_-]*$",
              maxLength: 60,
            },
            amountMinor: {
              $ref: "#/$defs/amountMinor",
            },
            currency: {
              $ref: "#/$defs/currency",
            },
          },
        },
      },
    },
  },
  fields: fieldsOf<ShippingZoneData>()([
    "key",
    "name",
    "countryCodes",
    "regionCodes",
    "postcodePatterns",
    "matchesUnion",
    "sortOrder",
    "rates",
  ]),
  creates: ["ShippingZone", "ShippingRate"],
  changes: [],
  // By the key the step names, as a method and a tax zone are found: a zone that
  // already holds it is left as it is. A step without one is found again by the
  // ledger alone, so its zone can never collide with one somebody else made.
  async find({ key }) {
    if (key === undefined) return null;
    const row = await prisma.shippingZone.findUnique({ where: { key }, select: { id: true } });
    return row ? { model: "ShippingZone", id: row.id } : null;
  },
  async apply({ rates, ...data }, context) {
    const zone = await createShippingZone(data, context.texts("/name")?.en ?? data.name);
    context.created("ShippingZone", zone.id);
    for (const rate of rates ?? []) {
      const method = await prisma.shippingMethod.findUnique({
        where: { key: rate.method },
        select: { id: true },
      });
      if (!method) throw new RecipeStepError(`no shipping method "${rate.method}"`);
      const created = await createShippingRate({
        methodId: method.id,
        zoneId: zone.id,
        amountMinor: Number(rate.amountMinor),
        currencyCode: rate.currency,
      });
      context.created("ShippingRate", created.id);
    }
  },
});

export const taxPresetKind = defineStepKind<TaxPresetData>({
  kind: "taxPreset",
  schema: {
    description: "A tax zone and the rates that apply in it, one per tax class.",
    type: "object",
    required: ["zone", "name", "rates"],
    additionalProperties: false,
    properties: {
      zone: {
        $ref: "#/$defs/key",
      },
      name: {
        $ref: "#/$defs/text",
      },
      countryCodes: {
        type: "array",
        maxItems: 300,
        items: {
          $ref: "#/$defs/country",
        },
      },
      isDefault: {
        type: "boolean",
      },
      rates: {
        type: "array",
        minItems: 1,
        maxItems: 20,
        items: {
          type: "object",
          required: ["class", "name", "percent"],
          additionalProperties: false,
          properties: {
            class: {
              $ref: "#/$defs/key",
            },
            name: {
              $ref: "#/$defs/text",
            },
            percent: {
              $ref: "#/$defs/percent",
            },
          },
        },
      },
    },
  },
  fields: fieldsOf<TaxPresetData>()(["zone", "name", "countryCodes", "isDefault", "rates"]),
  creates: ["TaxZone", "TaxRate"],
  changes: [],
  async find({ zone }) {
    const row = await prisma.taxZone.findUnique({ where: { key: zone }, select: { id: true } });
    return row ? { model: "TaxZone", id: row.id } : null;
  },
  async apply({ zone, name, countryCodes, isDefault, rates }, context) {
    const created = await createTaxZoneRow({ key: zone, name, countryCodes, isDefault });
    context.created("TaxZone", created.id);
    for (const rate of rates) {
      const saved = await createTaxRateForAdmin({
        taxClassKey: rate.class,
        taxZoneKey: zone,
        name: rate.name,
        components: [{ key: PRESET_COMPONENT, label: rate.name, percent: Number(rate.percent) }],
      });
      context.created("TaxRate", saved.id);
    }
  },
});

export const COMMERCE_RECIPE_KINDS: readonly StepKind[] = [
  productTypeKind,
  productKind,
  shippingMethodKind,
  shippingZoneKind,
  taxPresetKind,
];

/** How removal reads back and takes back a recipe's price, shipping and tax rows. */
export const COMMERCE_RECIPE_RECORDS: readonly RecordSpec[] = [
  defineRecordSpec({
    model: "EntryPrice",
    snapshot: async (id) =>
      without(
        await prisma.entryPrice.findFirst({
          where: { id, entry: whereForOrg("own_org", ROOT_ORGANIZATION_ID) },
        }),
      ),
    remove: async (id, row) => {
      await deleteEntryPriceForAdmin(String(row.entryId), id, access());
    },
  }),
  defineRecordSpec({
    model: "ShippingMethod",
    snapshot: async (id) => without(await prisma.shippingMethod.findUnique({ where: { id } })),
    dependents: async (id, removal) => {
      const rates = await prisma.shippingRate.findMany({
        where: { methodId: id },
        select: { id: true },
      });
      const added = foreign(
        "ShippingRate",
        rates.map((rate) => rate.id),
        removal,
      );
      return added > 0 ? `holds ${added} rates the recipe is not removing` : null;
    },
    remove: async (id) => {
      await deleteShippingMethod(id);
      // The titles a recipe wrote in other languages go with the method (#305).
      await removeAllEntityTranslations(shippingMethodTranslatable.type, id);
    },
  }),
  defineRecordSpec({
    model: "ShippingZone",
    snapshot: async (id) =>
      // The key never changes, and the zones installed before it existed were
      // recorded without one (#222): it says nothing about an operator's edit.
      without(await prisma.shippingZone.findUnique({ where: { id } }), ["key"]),
    dependents: async (id, removal) => {
      const rates = await prisma.shippingRate.findMany({
        where: { zoneId: id },
        select: { id: true },
      });
      const added = foreign(
        "ShippingRate",
        rates.map((rate) => rate.id),
        removal,
      );
      return added > 0 ? `holds ${added} rates the recipe is not removing` : null;
    },
    remove: (id) => deleteShippingZone(id),
  }),
  defineRecordSpec({
    model: "ShippingRate",
    snapshot: async (id) => without(await prisma.shippingRate.findUnique({ where: { id } })),
    remove: (id) => deleteShippingRate(id),
  }),
  defineRecordSpec({
    model: "TaxZone",
    snapshot: async (id) => without(await prisma.taxZone.findUnique({ where: { id } })),
    dependents: async (id, removal) => {
      const rates = await prisma.taxRate.findMany({
        where: { taxZoneId: id },
        select: { id: true },
      });
      const added = foreign(
        "TaxRate",
        rates.map((rate) => rate.id),
        removal,
      );
      return added > 0 ? `holds ${added} rates the recipe is not removing` : null;
    },
    remove: (id) => removeTaxZone(id),
  }),
  defineRecordSpec({
    model: "TaxRate",
    snapshot: async (id) => without(await prisma.taxRate.findUnique({ where: { id } })),
    remove: (id) => removeTaxRate(id),
  }),
];
