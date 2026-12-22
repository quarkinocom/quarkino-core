import { prisma } from "../../database/prisma.js";
import {
  defineRecipeSchemaDef,
  defineStepKind,
  fieldsOf,
  type RecipeName,
  type RecipeSchemaDef,
  type StepContext,
  type StepKind,
} from "../../recipes/define.js";
import { RecipeStepError } from "../../recipes/refs.js";
import { systemAccessFor } from "../authz/admin-access.js";
import type { FieldCondition } from "../fields/types.js";
import { getDefaultLocale } from "../i18n/locale-settings.js";
import { createMenuForAdmin } from "../menu/menu-admin.service.js";
import { createItemForAdmin } from "../menu/menu-item-admin.service.js";
import { ROOT_ORGANIZATION_ID } from "../organization/constants.js";
import { putEntrySpecForAdmin } from "../spec/entry-spec.service.js";
import {
  createSpecFormForAdmin,
  createSpecGroupForAdmin,
  createSpecKeyForAdmin,
} from "../spec/spec-admin.service.js";
import { setEntryTermsDirect } from "../taxonomy/entry-term.service.js";
import { createTaxonomyForAdmin } from "../taxonomy/taxonomy-admin.service.js";
import { createTermForAdmin } from "../taxonomy/term-admin.service.js";
import { createContentFieldDef } from "./content-field-admin.service.js";
import {
  attachFieldToType,
  createContentTypeDef,
  editContentTypeDef,
} from "./content-type-admin.service.js";
import { createEntryForAdmin, publishEntryForAdmin } from "./entry-admin.service.js";
import { addBlockToEntry } from "./entry-block-admin.service.js";
import { setEntryParent } from "./entry-move.service.js";
import {
  contentFieldIdOf,
  contentTypeIdOf,
  entryIdOf,
  findEntryHolding,
  findTermByRef,
  resolveDataRefs,
  specKeyIdsFor,
  taxonomyIdOf,
  termIdOf,
} from "./recipe-refs.js";

/**
 * Content's recipe kinds (M71 T71.8; M76 D76.9): the content-pool field, the
 * type, the entry, the menu, the taxonomy, the term and the spec sheet,
 * contributed by the content module with the vocabulary its kinds and its
 * dependants' share (`content.entryRef`, `content.termRef`,
 * `content.fieldAttachment`, `content.menuItem`). The helpers a dependant's
 * kind builds on (a product is an entry) are its public entry,
 * `src/modules/content/public/recipe-steps.ts`.
 */

/**
 * The names content's kinds introduce and refer to (#1270): a pool field, a
 * content type, and the fields a type holds. A drafted recipe is held to them,
 * so an entry of a type nobody made, or a value for a field its type does not
 * hold, is refused by name. A value that is an input (`{{inputs.x}}`) is not a
 * name until it is filled in, and is not checked.
 */
export const POOL_FIELD = "field";
export const CONTENT_TYPE = "contentType";
export const typeFieldSpace = (typeKey: string) => `contentType.field:${typeKey}`;

/** At most this many rows of each table are read for a draft's context. */
const NAMES_READ = 1000;

/** How a refusal says each: `the field "summary" of the content type "article"`. */
function labelOf(space: string, key: string): string {
  if (space === CONTENT_TYPE) return `the content type "${key}"`;
  if (space === POOL_FIELD) return `the field "${key}"`;
  return `the field "${key}" of the content type "${space.slice(typeFieldSpace("").length)}"`;
}

const named = (space: string, key: unknown): RecipeName[] =>
  typeof key === "string" && !key.includes("{{")
    ? [{ space, key, label: labelOf(space, key) }]
    : [];

/** The spaces content's kinds name things in, as a recipe's author is told. */
const CONTENT_SPACES: Readonly<Record<string, string>> = {
  [POOL_FIELD]: "the fields of the content pool, which a content type attaches",
  [CONTENT_TYPE]: "the content types",
  [typeFieldSpace("<type>")]:
    "the fields the content type <type> holds: an entry of that type fills these in its data, a block of it in its",
};

/** An entry's or a block's: its type, and a field of that type for each value it gives. */
function valuesOfType(type: string, data: unknown): RecipeName[] {
  const values = data && typeof data === "object" && !Array.isArray(data) ? Object.keys(data) : [];
  return [
    ...named(CONTENT_TYPE, type),
    ...(type.includes("{{") ? [] : values.flatMap((key) => named(typeFieldSpace(type), key))),
  ];
}

export interface FieldAttachment {
  field: string;
  required?: boolean;
  label?: string;
  group?: string;
  visibleWhen?: Record<string, unknown>;
}

export interface MenuItemData {
  label: string;
  linkType?: "INTERNAL" | "EXTERNAL" | "NONE";
  href?: string;
  target?: string;
  rel?: string;
  iconSlug?: string;
  config?: Record<string, unknown>;
  isActive?: boolean;
  children?: MenuItemData[];
}

/** Content's `fieldDefinition`: a field in the content pool. A form's field is engagement's `formField`. */
export interface FieldDefinitionData {
  pool?: "content";
  key: string;
  label: string;
  type:
    | "TEXT"
    | "TEXTAREA"
    | "RICHTEXT"
    | "NUMBER"
    | "BOOLEAN"
    | "DATE"
    | "SELECT"
    | "MULTISELECT"
    | "IMAGE"
    | "GALLERY"
    | "ALBUM"
    | "VIDEO"
    | "URL"
    | "REFERENCE"
    | "GROUP"
    | "TAXONOMY";
  placeholder?: string;
  helpText?: string;
  requiredByDefault?: boolean;
  minLength?: number;
  maxLength?: number;
  config?: Record<string, unknown>;
  fieldSet?: string;
}

export interface ContentTypeData {
  key: string;
  name: string;
  kind: "COLLECTION" | "SINGLETON" | "BLOCK";
  description?: string;
  isRoutable?: boolean;
  searchable?: boolean;
  config?: Record<string, unknown>;
  fields?: FieldAttachment[];
}

export interface EntryData {
  type: string;
  slug: string;
  title: string;
  locale?: string;
  /** `<type>/<slug>` of the entry this one translates. */
  translationOf?: string;
  status?: "DRAFT" | "PUBLISHED";
  data: Record<string, unknown>;
  seo?: Record<string, unknown>;
  sortOrder?: number;
  /** `<type>/<slug>`. */
  parent?: string;
  /** `<taxonomy>/<slug>` each. */
  terms?: string[];
  blocks?: Array<{ type: string; data: Record<string, unknown> }>;
  /** Values for the spec sheet the type names, by spec key; `disabled` hides keys. */
  specs?: { values: Record<string, unknown>; disabled?: string[] };
}

export interface MenuData {
  slug: string;
  name: string;
  location?: string;
  layout?: "STANDARD" | "MEGA" | "MULTI_COLUMN";
  locale?: string;
  isActive?: boolean;
  items?: MenuItemData[];
}

export interface TaxonomyData {
  key: string;
  name: string;
  description?: string;
  hierarchical?: boolean;
  contentTypes?: string[];
}

export interface TermData {
  taxonomy: string;
  slug: string;
  name: string;
  /** The parent term's slug, in the same taxonomy. */
  parent?: string;
  description?: string;
  iconSlug?: string;
  metadata?: Record<string, unknown>;
}

export interface SpecKeyData {
  key: string;
  label: string;
  type: "TEXT" | "TEXTAREA" | "BOOLEAN" | "NUMBER" | "SELECT" | "MULTISELECT";
  unit?: string;
  options?: string[];
  config?: Record<string, unknown>;
}

export interface SpecFormData {
  key: string;
  name: string;
  description?: string;
  groups: Array<{ name: string; description?: string; keys: SpecKeyData[] }>;
}

const access = () => systemAccessFor(ROOT_ORGANIZATION_ID);

export const fieldDefinitionKind = defineStepKind<FieldDefinitionData>({
  kind: "fieldDefinition",
  schema: {
    description: "A field in the content pool, which content types attach.",
    type: "object",
    required: ["key", "label", "type"],
    additionalProperties: false,
    properties: {
      pool: {
        // Recipes before M76 D76.9 name the pool; the only one left is content's.
        description: "A form's field is the formField kind, which takes no pool.",
        const: "content",
      },
      key: {
        $ref: "#/$defs/key",
      },
      label: {
        $ref: "#/$defs/text",
      },
      type: {
        enum: [
          "TEXT",
          "TEXTAREA",
          "RICHTEXT",
          "NUMBER",
          "BOOLEAN",
          "DATE",
          "SELECT",
          "MULTISELECT",
          "IMAGE",
          "GALLERY",
          "ALBUM",
          "VIDEO",
          "URL",
          "REFERENCE",
          "GROUP",
          "TAXONOMY",
        ],
      },
      placeholder: {
        $ref: "#/$defs/text",
      },
      helpText: {
        type: "string",
        maxLength: 500,
      },
      requiredByDefault: {
        type: "boolean",
      },
      minLength: {
        type: "integer",
        minimum: 0,
      },
      maxLength: {
        type: "integer",
        minimum: 1,
      },
      config: {
        $ref: "#/$defs/object",
      },
      fieldSet: {
        $ref: "#/$defs/key",
      },
    },
  },
  fields: fieldsOf<FieldDefinitionData>()([
    "pool",
    "key",
    "label",
    "type",
    "placeholder",
    "helpText",
    "requiredByDefault",
    "minLength",
    "maxLength",
    "config",
    "fieldSet",
  ]),
  creates: ["ContentFieldDefinition"],
  changes: [],
  async find({ key }) {
    const row = await prisma.contentFieldDefinition.findUnique({
      where: { key },
      select: { id: true },
    });
    return row ? { model: "ContentFieldDefinition", id: row.id } : null;
  },
  async apply(data, context) {
    const field = await createContentFieldDef(
      {
        key: data.key,
        label: data.label,
        type: data.type,
        placeholder: data.placeholder,
        helpText: data.helpText,
        config: data.config,
        fieldSetKey: data.fieldSet,
        requiredByDefault: data.requiredByDefault,
        minLength: data.minLength,
        maxLength: data.maxLength,
      },
      access(),
      { targetsMayFollow: true },
    );
    context.created("ContentFieldDefinition", field.id);
  },
  names: {
    spaces: CONTENT_SPACES,
    async existing() {
      const rows = await prisma.contentFieldDefinition.findMany({
        select: { key: true },
        orderBy: { key: "asc" },
        take: NAMES_READ,
      });
      return rows.flatMap((row) => named(POOL_FIELD, row.key));
    },
    provides: (data) => named(POOL_FIELD, data.key),
    refers: () => [],
  },
});

/**
 * Attach fields to a type, in order, and record each attachment. `positions`
 * places each at its own `sortOrder`; without it, each goes after the last.
 */
export async function attachFields(
  typeId: string,
  fields: readonly FieldAttachment[],
  context: StepContext,
  positions?: readonly number[],
): Promise<void> {
  for (const [index, field] of fields.entries()) {
    const fieldId = await contentFieldIdOf(field.field);
    await attachFieldToType(
      typeId,
      {
        fieldId,
        required: field.required,
        labelOverride: field.label,
        group: field.group,
        visibleWhen: field.visibleWhen as FieldCondition | undefined,
        ...(positions ? { sortOrder: positions[index] } : {}),
      },
      access(),
    );
    const attached = await prisma.contentTypeField.findUniqueOrThrow({
      where: { contentTypeId_fieldId: { contentTypeId: typeId, fieldId } },
      select: { id: true },
    });
    context.created("ContentTypeField", attached.id);
  }
}

export const contentTypeKind = defineStepKind<ContentTypeData>({
  kind: "contentType",
  schema: {
    description: "A content type and its fields, in order.",
    type: "object",
    required: ["key", "name", "kind"],
    additionalProperties: false,
    properties: {
      key: {
        type: "string",
        pattern: "^[a-z][a-z0-9_-]*$",
        maxLength: 80,
      },
      name: {
        $ref: "#/$defs/text",
      },
      kind: {
        enum: ["COLLECTION", "SINGLETON", "BLOCK"],
      },
      description: {
        type: "string",
        maxLength: 500,
      },
      isRoutable: {
        type: "boolean",
      },
      searchable: {
        type: "boolean",
      },
      config: {
        description: "Inheritance and reverse relations, as the content-type API takes them.",
        $ref: "#/$defs/object",
      },
      fields: {
        type: "array",
        maxItems: 200,
        items: {
          $ref: "#/$defs/content.fieldAttachment",
        },
      },
    },
  },
  fields: fieldsOf<ContentTypeData>()([
    "key",
    "name",
    "kind",
    "description",
    "isRoutable",
    "searchable",
    "config",
    "fields",
  ]),
  creates: ["ContentType", "ContentTypeField"],
  changes: [],
  async find({ key }) {
    const row = await prisma.contentType.findUnique({ where: { key }, select: { id: true } });
    return row ? { model: "ContentType", id: row.id } : null;
  },
  async apply(data, context) {
    const type = await createContentTypeDef(
      {
        key: data.key,
        name: data.name,
        kind: data.kind,
        description: data.description,
        isRoutable: data.isRoutable,
        searchable: data.searchable,
      },
      access(),
    );
    context.created("ContentType", type.id);
    // After the fields, since a relation in the config may name one.
    await attachFields(type.id, data.fields ?? [], context);
    if (data.config) await editContentTypeDef(type.id, { config: data.config }, access());
  },
  names: {
    spaces: CONTENT_SPACES,
    async existing() {
      const rows = await prisma.contentType.findMany({
        select: { key: true, fields: { select: { field: { select: { key: true } } } } },
        orderBy: { key: "asc" },
        take: NAMES_READ,
      });
      return rows.flatMap((row) => [
        ...named(CONTENT_TYPE, row.key),
        ...row.fields.flatMap((attached) => named(typeFieldSpace(row.key), attached.field.key)),
      ]);
    },
    provides: (data) => [
      ...named(CONTENT_TYPE, data.key),
      ...(data.fields ?? []).flatMap((attached) => named(typeFieldSpace(data.key), attached.field)),
    ],
    refers: (data) => (data.fields ?? []).flatMap((attached) => named(POOL_FIELD, attached.field)),
  },
});

/** The locale an entry is written in: its own, or the instance's default. */
async function localeOf(data: { locale?: string }): Promise<string> {
  return data.locale ?? (await getDefaultLocale());
}

export async function findEntryStep(
  typeKey: string,
  data: { slug: string; locale?: string },
): Promise<{ model: "Entry"; id: string } | null> {
  const row = await findEntryHolding(typeKey, data.slug, await localeOf(data));
  return row ? { model: "Entry", id: row.id } : null;
}

/** Create an entry and everything a step hangs on it, recording the entry first. */
export async function createEntryStep(
  typeKey: string,
  data: Omit<EntryData, "type">,
  context: StepContext,
): Promise<string> {
  const locale = await localeOf(data);
  const created = await createEntryForAdmin(
    {
      contentTypeId: await contentTypeIdOf(typeKey),
      title: data.title,
      slug: data.slug,
      locale,
      data: (await resolveDataRefs(data.data, locale)) as Record<string, unknown>,
      seo: data.seo,
      sortOrder: data.sortOrder,
      ...(data.translationOf ? { translationOf: await entryIdOf(data.translationOf) } : {}),
    },
    null,
    access(),
  );
  context.created("Entry", created.id);
  if (data.parent) {
    await setEntryParent(created.id, await entryIdOf(data.parent, locale), access());
  }
  if (data.terms && data.terms.length > 0) {
    const ids = await Promise.all(data.terms.map((ref) => termIdOf(ref)));
    await setEntryTermsDirect(created.id, ids, access());
  }
  for (const block of data.blocks ?? []) {
    await addBlockToEntry(
      created.id,
      {
        blockTypeId: await contentTypeIdOf(block.type),
        data: (await resolveDataRefs(block.data, locale)) as Record<string, unknown>,
      },
      access(),
    );
  }
  if (data.specs) {
    const ids = await specKeyIdsFor(typeKey);
    const idOf = (key: string) => {
      const id = ids.get(key);
      if (!id) throw new RecipeStepError(`the spec sheet of "${typeKey}" has no key "${key}"`);
      return id;
    };
    await putEntrySpecForAdmin(
      created.id,
      {
        values: Object.fromEntries(
          Object.entries(data.specs.values).map(([key, value]) => [idOf(key), value]),
        ),
        disabledKeyIds: (data.specs.disabled ?? []).map(idOf),
      },
      access(),
    );
  }
  // Last, so a page is never public with half of what the recipe gave it.
  if (data.status === "PUBLISHED") await publishEntryForAdmin(created.id, access(), null);
  return created.id;
}

export const specFormKind = defineStepKind<SpecFormData>({
  kind: "specForm",
  schema: {
    description:
      "A spec sheet: named groups of typed keys that the entries of a content type fill in. A type takes it through its config's specFormKey, and an entry's specs give the values.",
    type: "object",
    required: ["key", "name", "groups"],
    additionalProperties: false,
    properties: {
      key: {
        $ref: "#/$defs/slug",
      },
      name: {
        $ref: "#/$defs/text",
      },
      description: {
        type: "string",
        maxLength: 500,
      },
      groups: {
        type: "array",
        minItems: 1,
        maxItems: 50,
        items: {
          type: "object",
          required: ["name", "keys"],
          additionalProperties: false,
          properties: {
            name: {
              $ref: "#/$defs/text",
            },
            description: {
              type: "string",
              maxLength: 500,
            },
            keys: {
              type: "array",
              minItems: 1,
              maxItems: 100,
              items: {
                type: "object",
                required: ["key", "label", "type"],
                additionalProperties: false,
                properties: {
                  key: {
                    $ref: "#/$defs/key",
                  },
                  label: {
                    $ref: "#/$defs/text",
                  },
                  type: {
                    description: "One of the six simple types a spec sheet takes.",
                    enum: ["TEXT", "TEXTAREA", "BOOLEAN", "NUMBER", "SELECT", "MULTISELECT"],
                  },
                  unit: {
                    type: "string",
                    maxLength: 40,
                  },
                  options: {
                    type: "array",
                    maxItems: 200,
                    uniqueItems: true,
                    items: {
                      type: "string",
                      minLength: 1,
                      maxLength: 120,
                    },
                  },
                  config: {
                    $ref: "#/$defs/object",
                  },
                },
              },
            },
          },
        },
      },
    },
  },
  fields: fieldsOf<SpecFormData>()(["key", "name", "description", "groups"]),
  creates: ["SpecForm"],
  changes: [],
  async find({ key }) {
    const row = await prisma.specForm.findUnique({ where: { key }, select: { id: true } });
    return row ? { model: "SpecForm", id: row.id } : null;
  },
  // Its groups and keys belong to it and go with it, so the form is the one
  // record; its snapshot includes them.
  async apply({ key, name, description, groups }, context) {
    const form = await createSpecFormForAdmin({ key, name, description }, access());
    context.created("SpecForm", form.id);
    for (const group of groups) {
      const created = await createSpecGroupForAdmin(
        form.id,
        { name: group.name, description: group.description },
        access(),
      );
      for (const spec of group.keys) {
        await createSpecKeyForAdmin(
          form.id,
          created.id,
          {
            key: spec.key,
            label: spec.label,
            type: spec.type,
            unit: spec.unit,
            options: spec.options,
            config: spec.config,
          },
          access(),
        );
      }
    }
  },
});

export const entryKind = defineStepKind<EntryData>({
  kind: "entry",
  schema: {
    description:
      'An entry of a content type. In `data`, another entry is {"entry": "<type>/<slug>"}, a term {"term": "<taxonomy>/<slug>"} and an image {"asset": "<placeholder key>"}.',
    type: "object",
    required: ["type", "slug", "title", "data"],
    additionalProperties: false,
    properties: {
      type: {
        type: "string",
        pattern: "^[a-z][a-z0-9_-]*$",
        maxLength: 80,
      },
      slug: {
        $ref: "#/$defs/slug",
      },
      title: {
        $ref: "#/$defs/text",
      },
      locale: {
        $ref: "#/$defs/locale",
      },
      translationOf: {
        description: "The entry, in the default locale, this one translates.",
        $ref: "#/$defs/content.entryRef",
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
      sortOrder: {
        type: "integer",
        minimum: 0,
      },
      parent: {
        $ref: "#/$defs/content.entryRef",
      },
      terms: {
        type: "array",
        maxItems: 100,
        uniqueItems: true,
        items: {
          $ref: "#/$defs/content.termRef",
        },
      },
      blocks: {
        type: "array",
        maxItems: 100,
        items: {
          type: "object",
          required: ["type", "data"],
          additionalProperties: false,
          properties: {
            type: {
              type: "string",
              pattern: "^[a-z][a-z0-9_-]*$",
              maxLength: 80,
            },
            data: {
              $ref: "#/$defs/object",
            },
          },
        },
      },
      specs: {
        description:
          "Values for the spec sheet the entry's type names, by spec key. `disabled` hides keys this entry does not have.",
        type: "object",
        required: ["values"],
        additionalProperties: false,
        properties: {
          values: {
            type: "object",
            maxProperties: 200,
            propertyNames: {
              $ref: "#/$defs/key",
            },
          },
          disabled: {
            type: "array",
            maxItems: 200,
            uniqueItems: true,
            items: {
              $ref: "#/$defs/key",
            },
          },
        },
      },
    },
  },
  fields: fieldsOf<EntryData>()([
    "type",
    "slug",
    "title",
    "locale",
    "translationOf",
    "status",
    "data",
    "seo",
    "sortOrder",
    "parent",
    "terms",
    "blocks",
    "specs",
  ]),
  creates: ["Entry"],
  changes: [],
  find: (data) => findEntryStep(data.type, data),
  async apply({ type, ...data }, context) {
    await createEntryStep(type, data, context);
  },
  names: {
    spaces: CONTENT_SPACES,
    existing: () => Promise.resolve([]),
    provides: () => [],
    refers: (data) => [
      ...valuesOfType(data.type, data.data),
      ...(data.blocks ?? []).flatMap((block) => valuesOfType(block.type, block.data)),
    ],
  },
});

async function createItems(
  menuId: string,
  parentId: string | null,
  items: readonly MenuItemData[],
  context: StepContext,
): Promise<void> {
  for (const { children, ...item } of items) {
    const node = await createItemForAdmin(menuId, { ...item, parentId });
    context.created("MenuItem", node.id);
    await createItems(menuId, node.id, children ?? [], context);
  }
}

export const menuKind = defineStepKind<MenuData>({
  kind: "menu",
  schema: {
    type: "object",
    required: ["slug", "name"],
    additionalProperties: false,
    properties: {
      slug: {
        $ref: "#/$defs/slug",
      },
      name: {
        $ref: "#/$defs/text",
      },
      location: {
        type: "string",
        maxLength: 60,
      },
      layout: {
        enum: ["STANDARD", "MEGA", "MULTI_COLUMN"],
      },
      locale: {
        $ref: "#/$defs/locale",
      },
      isActive: {
        type: "boolean",
      },
      items: {
        type: "array",
        maxItems: 200,
        items: {
          $ref: "#/$defs/content.menuItem",
        },
      },
    },
  },
  fields: fieldsOf<MenuData>()([
    "slug",
    "name",
    "location",
    "layout",
    "locale",
    "isActive",
    "items",
  ]),
  creates: ["Menu", "MenuItem"],
  changes: [],
  async find({ slug }) {
    const row = await prisma.menu.findUnique({ where: { slug }, select: { id: true } });
    return row ? { model: "Menu", id: row.id } : null;
  },
  async apply({ items, ...data }, context) {
    const created = await createMenuForAdmin(data);
    context.created("Menu", created.id);
    await createItems(created.id, null, items ?? [], context);
  },
});

export const taxonomyKind = defineStepKind<TaxonomyData>({
  kind: "taxonomy",
  schema: {
    type: "object",
    required: ["key", "name"],
    additionalProperties: false,
    properties: {
      key: {
        type: "string",
        pattern: "^[a-z0-9]+(?:[_-][a-z0-9]+)*$",
        maxLength: 80,
      },
      name: {
        $ref: "#/$defs/text",
      },
      description: {
        type: "string",
        maxLength: 500,
      },
      hierarchical: {
        type: "boolean",
      },
      contentTypes: {
        type: "array",
        maxItems: 50,
        uniqueItems: true,
        items: {
          type: "string",
          pattern: "^[a-z][a-z0-9_-]*$",
          maxLength: 80,
        },
      },
    },
  },
  fields: fieldsOf<TaxonomyData>()(["key", "name", "description", "hierarchical", "contentTypes"]),
  creates: ["Taxonomy"],
  changes: [],
  async find({ key }) {
    const row = await prisma.taxonomy.findUnique({ where: { key }, select: { id: true } });
    return row ? { model: "Taxonomy", id: row.id } : null;
  },
  async apply({ contentTypes, ...data }, context) {
    const created = await createTaxonomyForAdmin(
      { ...data, contentTypeKeys: contentTypes },
      access(),
    );
    context.created("Taxonomy", created.id);
  },
});

export const termKind = defineStepKind<TermData>({
  kind: "term",
  schema: {
    description:
      "A term of a taxonomy, under its parent when it has one. A parent comes before its children.",
    type: "object",
    required: ["taxonomy", "slug", "name"],
    additionalProperties: false,
    properties: {
      taxonomy: {
        type: "string",
        pattern: "^[a-z0-9]+(?:[_-][a-z0-9]+)*$",
        maxLength: 80,
      },
      slug: {
        $ref: "#/$defs/slug",
      },
      name: {
        $ref: "#/$defs/text",
      },
      parent: {
        $ref: "#/$defs/slug",
      },
      description: {
        type: "string",
        maxLength: 500,
      },
      iconSlug: {
        type: "string",
        maxLength: 80,
      },
      metadata: {
        $ref: "#/$defs/object",
      },
    },
  },
  fields: fieldsOf<TermData>()([
    "taxonomy",
    "slug",
    "name",
    "parent",
    "description",
    "iconSlug",
    "metadata",
  ]),
  creates: ["Term"],
  changes: [],
  async find({ taxonomy: key, slug }) {
    const row = await findTermByRef(`${key}/${slug}`);
    return row ? { model: "Term", id: row.id } : null;
  },
  async apply({ taxonomy: key, parent, ...data }, context) {
    const parentId = parent ? await termIdOf(`${key}/${parent}`) : null;
    const created = await createTermForAdmin(
      await taxonomyIdOf(key),
      { ...data, parentId },
      access(),
    );
    context.created("Term", created.id);
  },
});

/** The vocabulary content's kinds share with its dependants' (M76 D76.9). */
export const CONTENT_RECIPE_DEFS: readonly RecipeSchemaDef[] = [
  defineRecipeSchemaDef({
    name: "content.entryRef",
    schema: {
      description: "Another entry, by its type and slug: <type>/<slug>.",
      type: "string",
      pattern: "^[a-z][a-z0-9_-]*/[a-z0-9]+(?:-[a-z0-9]+)*$",
      maxLength: 200,
    },
  }),
  defineRecipeSchemaDef({
    name: "content.termRef",
    schema: {
      description: "A term, by its taxonomy and slug: <taxonomy>/<slug>.",
      type: "string",
      pattern: "^[a-z0-9]+(?:[_-][a-z0-9]+)*/[a-z0-9]+(?:-[a-z0-9]+)*$",
      maxLength: 200,
    },
  }),
  defineRecipeSchemaDef({
    name: "content.fieldAttachment",
    schema: {
      description: "A field on a type or a form, by the field's key. Its position is its order.",
      type: "object",
      required: ["field"],
      additionalProperties: false,
      properties: {
        field: {
          $ref: "#/$defs/key",
        },
        required: {
          type: "boolean",
        },
        label: {
          $ref: "#/$defs/text",
        },
        group: {
          $ref: "#/$defs/text",
        },
        visibleWhen: {
          $ref: "#/$defs/object",
        },
      },
    },
  }),
  defineRecipeSchemaDef({
    name: "content.menuItem",
    schema: {
      type: "object",
      required: ["label"],
      additionalProperties: false,
      properties: {
        label: {
          $ref: "#/$defs/text",
        },
        linkType: {
          enum: ["INTERNAL", "EXTERNAL", "NONE"],
        },
        href: {
          type: "string",
          maxLength: 2048,
        },
        target: {
          type: "string",
          maxLength: 20,
        },
        rel: {
          type: "string",
          maxLength: 100,
        },
        iconSlug: {
          type: "string",
          maxLength: 80,
        },
        config: {
          $ref: "#/$defs/object",
        },
        isActive: {
          type: "boolean",
        },
        children: {
          type: "array",
          maxItems: 100,
          items: {
            $ref: "#/$defs/content.menuItem",
          },
        },
      },
    },
  }),
];

export const CONTENT_RECIPE_KINDS: readonly StepKind[] = [
  fieldDefinitionKind,
  contentTypeKind,
  entryKind,
  menuKind,
  taxonomyKind,
  termKind,
  specFormKind,
];
