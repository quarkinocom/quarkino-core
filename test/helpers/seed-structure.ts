import type { PrismaClient } from "../../src/generated/prisma/client.js";
import { PRODUCT_TYPE_KEY } from "../../src/services/catalog/catalog-read.service.js";
import { PRODUCT_KIND_FIELD, resolveProductKind } from "../../src/services/catalog/product-kind.js";

/**
 * The SHAPE of what the seed installs, with its words left out (M69 T69.2).
 *
 * M69 rewrote the seed's content — every client's copy became neutral — and the
 * claim that makes that safe is that nothing the seed DEMONSTRATES moved: the
 * same content types with the same field kinds, the same block placements, the
 * same form field kinds, the same products by kind, the same reference edges,
 * the same spec value types. This reads exactly that back from a seeded
 * database, so the claim is a comparison rather than a promise.
 *
 * M71 moves the seed into reference data and recipes, and reuses this as its
 * parity check: a recipe that installs the same shape installs the same demo.
 *
 * Keys are kept (a content type is identified by its key), but no title, slug
 * or copy is — those are exactly what M69 was allowed to change.
 */
export interface SeedStructure {
  contentTypes: Record<
    string,
    {
      kind: string;
      routable: boolean;
      /** The reference field this type inherits through (M14), or null. */
      inheritsFrom: string | null;
      /** The keys its `config` sets — its relation, spec and case behaviour, by name. */
      configKeys: string[];
      reverseRelations: number;
      /** `fieldKey:TYPE`, in the type's field order. */
      fields: string[];
      /** Entries per locale. */
      entries: Record<string, number>;
      /** Whether the type is case-enabled (M22). */
      caseEnabled: boolean;
    }
  >;
  /** Block placements in compositions, by block type. */
  blockPlacements: Record<string, number>;
  /** Form field kinds in field order, by form. */
  forms: Record<string, string[]>;
  /** Products by fulfilment kind, over every type that declares one. */
  productKinds: Record<string, number>;
  /** Entries holding a value in each REFERENCE field, as `typeKey.fieldKey`. */
  references: Record<string, number>;
  /** Spec forms: group count, and keys by value type. */
  specForms: Record<string, { groups: number; keyTypes: Record<string, number> }>;
  /** Terms per taxonomy, and how many of them have a parent. */
  taxonomies: Record<string, { terms: number; nested: number }>;
  /** Items per menu. */
  menus: Record<string, number>;
  cases: number;
}

const bump = (record: Record<string, number>, key: string, by = 1) => {
  record[key] = (record[key] ?? 0) + by;
};

const sorted = <T>(record: Record<string, T>): Record<string, T> =>
  Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)));

export async function seedStructure(prisma: PrismaClient): Promise<SeedStructure> {
  const types = await prisma.contentType.findMany({
    include: { fields: { include: { field: true }, orderBy: { sortOrder: "asc" } } },
  });
  const entries = await prisma.entry.findMany({
    select: { contentTypeId: true, locale: true, data: true },
  });
  const keyOf = new Map(types.map((type) => [type.id, type.key]));

  const contentTypes: SeedStructure["contentTypes"] = {};
  for (const type of types) {
    const config = (type.config ?? {}) as {
      inheritsFrom?: { fieldKey?: unknown } | string;
      reverseRelations?: unknown[];
      case?: unknown;
    };
    const inherits = config.inheritsFrom;
    contentTypes[type.key] = {
      kind: type.kind,
      routable: type.isRoutable,
      inheritsFrom:
        typeof inherits === "string"
          ? inherits
          : typeof inherits?.fieldKey === "string"
            ? inherits.fieldKey
            : null,
      configKeys: Object.keys(config).sort(),
      reverseRelations: Array.isArray(config.reverseRelations) ? config.reverseRelations.length : 0,
      fields: type.fields.map((attached) => `${attached.field.key}:${attached.field.type}`),
      entries: {},
      caseEnabled: config.case !== undefined && config.case !== null,
    };
  }

  const productKinds: Record<string, number> = {};
  const references: Record<string, number> = {};
  // The catalog's product type, and any other type that declares a kind. An
  // absent `product_kind` reads as PHYSICAL, exactly as checkout reads it.
  const kindTypes = new Set(
    types
      .filter(
        (type) =>
          type.key === PRODUCT_TYPE_KEY ||
          type.fields.some((attached) => attached.field.key === PRODUCT_KIND_FIELD),
      )
      .map((type) => type.id),
  );
  const referenceFields = new Map(
    types.map((type) => [
      type.id,
      type.fields
        .filter((attached) => attached.field.type === "REFERENCE")
        .map((attached) => attached.field.key),
    ]),
  );
  for (const entry of entries) {
    const typeKey = keyOf.get(entry.contentTypeId)!;
    bump(contentTypes[typeKey]!.entries, entry.locale);
    if (kindTypes.has(entry.contentTypeId)) bump(productKinds, resolveProductKind(entry.data));
    const data = (entry.data ?? {}) as Record<string, unknown>;
    for (const field of referenceFields.get(entry.contentTypeId) ?? []) {
      const value = data[field];
      const present = Array.isArray(value)
        ? value.length > 0
        : value !== undefined && value !== null && value !== "";
      if (present) bump(references, `${typeKey}.${field}`);
    }
  }
  for (const type of Object.values(contentTypes)) type.entries = sorted(type.entries);

  const blockPlacements: Record<string, number> = {};
  for (const group of await prisma.entryBlock.groupBy({ by: ["blockTypeId"], _count: true })) {
    bump(blockPlacements, keyOf.get(group.blockTypeId)!, group._count);
  }

  const forms: Record<string, string[]> = {};
  for (const form of await prisma.form.findMany({
    include: { fields: { include: { field: true }, orderBy: { sortOrder: "asc" } } },
  })) {
    forms[form.slug] = form.fields.map((attached) => attached.field.type);
  }

  const specForms: SeedStructure["specForms"] = {};
  for (const form of await prisma.specForm.findMany({
    include: { groups: { include: { keys: true } } },
  })) {
    const keyTypes: Record<string, number> = {};
    for (const group of form.groups) for (const key of group.keys) bump(keyTypes, key.type);
    specForms[form.key] = { groups: form.groups.length, keyTypes: sorted(keyTypes) };
  }

  const taxonomies: SeedStructure["taxonomies"] = {};
  for (const taxonomy of await prisma.taxonomy.findMany({ include: { terms: true } })) {
    taxonomies[taxonomy.key] = {
      terms: taxonomy.terms.length,
      nested: taxonomy.terms.filter((term) => term.parentId !== null).length,
    };
  }

  const menus: Record<string, number> = {};
  for (const menu of await prisma.menu.findMany({
    include: { _count: { select: { items: true } } },
  })) {
    menus[menu.slug] = menu._count.items;
  }

  return {
    contentTypes: sorted(contentTypes),
    blockPlacements: sorted(blockPlacements),
    forms: sorted(forms),
    productKinds: sorted(productKinds),
    references: sorted(references),
    specForms: sorted(specForms),
    taxonomies: sorted(taxonomies),
    menus: sorted(menus),
    cases: await prisma.case.count(),
  };
}
