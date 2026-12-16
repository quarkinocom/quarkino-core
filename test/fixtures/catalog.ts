import { prisma } from "../../src/database/prisma.js";
import type { ContentFieldType, Prisma } from "../../src/generated/prisma/client.js";
import { productFields, productType } from "../../src/services/catalog/reference-data.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";
import { syncReference } from "../helpers/reference.js";

/**
 * A catalogue for tests that browse, filter or validate products (M71
 * T71.11).
 *
 * The `product` type and the five fields commerce reads come from the
 * reference data, as on any install. The rest is this fixture's: a `brand`
 * and a `collection` type, and the product attributes the catalogue tests
 * filter and validate on, with option lists of their own. A shop's real
 * catalogue is the `shop` recipe's (T71.9).
 *
 * `color` and `material` are the catalogue's facets, because they say so
 * (`facet: true`): the public catalogue names no field of its own (#1286).
 */

interface FieldSpec {
  key: string;
  label: string;
  type: ContentFieldType;
  config?: Prisma.InputJsonValue;
}

const options = (values: readonly string[]) => ({ options: values.map((value) => ({ value })) });
/** A choice the public catalogue filters on and counts (#1286). */
const facet = (values: readonly string[]) => ({ ...options(values), facet: true });

export const CATALOG_FIXTURE = {
  colors: ["black", "brown", "beige", "white", "grey", "blue", "red", "green", "other"],
  materials: ["leather", "canvas", "cotton", "wool", "metal", "wood", "other"],
} as const;

const FIELDS: FieldSpec[] = [
  { key: "excerpt", label: "Short description", type: "TEXT" },
  { key: "body", label: "Description", type: "RICHTEXT" },
  { key: "logo", label: "Logo", type: "IMAGE" },
  { key: "cover", label: "Cover image", type: "IMAGE" },
  { key: "quantity", label: "Quantity", type: "NUMBER" },
  { key: "brand", label: "Brand", type: "REFERENCE", config: { refContentTypeKey: "brand" } },
  {
    key: "collections",
    label: "Collections",
    type: "GROUP",
    config: {
      subFields: [
        { key: "collection", type: "REFERENCE", config: { refContentTypeKey: "collection" } },
      ],
    },
  },
  { key: "color", label: "Color", type: "SELECT", config: facet(CATALOG_FIXTURE.colors) },
  {
    key: "material",
    label: "Material",
    type: "SELECT",
    config: facet(CATALOG_FIXTURE.materials),
  },
  {
    key: "reference",
    label: "Reference code",
    type: "TEXT",
    config: { shared: true, unique: true },
  },
  { key: "origin", label: "Origin", type: "TEXT" },
  {
    key: "dimensions",
    label: "Dimensions (cm)",
    type: "GROUP",
    config: {
      subFields: [
        { key: "width", type: "NUMBER" },
        { key: "height", type: "NUMBER" },
        { key: "depth", type: "NUMBER" },
      ],
    },
  },
  { key: "gallery", label: "Image gallery", type: "GALLERY", config: { assetKind: "IMAGE" } },
  {
    key: "product_media",
    label: "Media",
    type: "GROUP",
    config: {
      subFields: [
        { key: "image", type: "IMAGE", required: true },
        { key: "alt", type: "TEXT" },
        { key: "role", type: "SELECT", config: options(["product", "editorial"]) },
        { key: "sort", type: "NUMBER" },
      ],
    },
  },
];

/**
 * The product form, beside commerce's own five: they hold places 2, 3, 4, 6
 * and 24, which the reference data fixes, and these take the rest in order.
 */
const PRODUCT_FIELDS = [
  "excerpt",
  "body",
  "quantity",
  "brand",
  "collections",
  "color",
  "material",
  "reference",
  "origin",
  "dimensions",
  "gallery",
  "product_media",
];
const TAKEN = new Set([2, 3, 4, 6, 24]);

export interface CatalogFixture {
  productTypeId: string;
  brandTypeId: string;
  collectionTypeId: string;
}

async function collectionType(key: string, name: string, fieldKeys: readonly string[]) {
  const type = await prisma.contentType.create({
    data: { key, name, kind: "COLLECTION", isRoutable: true },
  });
  await attach(type.id, fieldKeys, () => true);
  return type.id;
}

/** Link `fieldKeys` to a type, each at the next place `free` allows. */
async function attach(
  contentTypeId: string,
  fieldKeys: readonly string[],
  free: (place: number) => boolean,
): Promise<void> {
  const fields = await prisma.contentFieldDefinition.findMany({
    where: { key: { in: [...fieldKeys] } },
  });
  const idOf = new Map(fields.map((field) => [field.key, field.id]));
  let place = 0;
  for (const key of fieldKeys) {
    while (!free(place)) place += 1;
    await prisma.contentTypeField.create({
      data: { contentTypeId, fieldId: idOf.get(key)!, sortOrder: place },
    });
    place += 1;
  }
}

/** Write the catalogue model above and return its type ids. Run it on a reset database. */
export async function catalogFixture(): Promise<CatalogFixture> {
  await syncReference(productFields, productType);
  await prisma.contentFieldDefinition.createMany({
    data: FIELDS.map(({ config, ...field }) => ({ ...field, ...(config ? { config } : {}) })),
  });
  const brandTypeId = await collectionType("brand", "Brand", ["logo", "body"]);
  const collectionTypeId = await collectionType("collection", "Collection", [
    "cover",
    "body",
    "excerpt",
  ]);
  const product = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
  await attach(product.id, PRODUCT_FIELDS, (place) => !TAKEN.has(place));
  return { productTypeId: product.id, brandTypeId, collectionTypeId };
}

/**
 * Three published products over two brands and one collection, for a test
 * that browses a catalogue end to end. Every value a test asserts is here.
 */
export const SAMPLE_CATALOG = {
  brands: { house: "house-brand", other: "other-brand" },
  collection: "black-edit",
  products: [
    {
      slug: "leather-bag-black",
      brand: "house",
      inCollection: true,
      data: { price_cents: 320000, color: "black", material: "leather", reference: "SAMPLE-1" },
    },
    {
      slug: "canvas-shopper-white",
      brand: "other",
      inCollection: false,
      data: { price_cents: 240000, color: "white", material: "canvas", reference: "SAMPLE-2" },
    },
    {
      slug: "canvas-tote-black",
      brand: "house",
      inCollection: true,
      data: { price_cents: 210000, color: "black", material: "canvas", reference: "SAMPLE-3" },
    },
  ],
} as const;

async function published(contentTypeId: string, slug: string, data: Prisma.InputJsonValue) {
  return prisma.entry.create({
    data: {
      organizationId: ROOT_ORGANIZATION_ID,
      contentTypeId,
      slug,
      urlEncode: slug,
      title: slug,
      locale: "en",
      status: "PUBLISHED",
      publishedAt: new Date(),
      data,
    },
  });
}

/** `catalogFixture()`, then `SAMPLE_CATALOG`'s entries, with the reference edges the API reads. */
export async function sampleCatalogFixture(): Promise<CatalogFixture> {
  const types = await catalogFixture();
  const brands = {
    house: (await published(types.brandTypeId, SAMPLE_CATALOG.brands.house, {})).id,
    other: (await published(types.brandTypeId, SAMPLE_CATALOG.brands.other, {})).id,
  };
  const collection = (await published(types.collectionTypeId, SAMPLE_CATALOG.collection, {})).id;
  for (const product of SAMPLE_CATALOG.products) {
    const brand = brands[product.brand];
    const entry = await published(types.productTypeId, product.slug, {
      availability: "in_stock",
      quantity: 1,
      ...product.data,
      brand,
      collections: product.inCollection ? [{ collection }] : [],
    });
    await prisma.entryReference.createMany({
      data: [
        { fromEntryId: entry.id, toEntryId: brand, fieldKey: "brand", sortOrder: 0 },
        ...(product.inCollection
          ? [
              {
                fromEntryId: entry.id,
                toEntryId: collection,
                fieldKey: "collections.collection",
                sortOrder: 1,
              },
            ]
          : []),
      ],
    });
  }
  return types;
}
