import {
  defineReferenceData,
  type ReferenceFields,
  type ReferenceStore,
} from "../../../data/reference/define.js";
import { tableStore } from "../../../data/reference/stores.js";
import { TOUR_TYPE_KEY } from "./onboarding.service.js";

/**
 * The first-run tour's content type (M62b T62.7; moved from
 * `prisma/seed/onboarding.ts` in M71 T71.3).
 *
 * The tour is content, because the content engine already does everything a
 * coach-mark needs: a title, a body, an order, a translation and an editor.
 * The type and its four fields are written; no step ever is: a shipped tour
 * would be this repository's onboarding shown to somebody else's customers.
 *
 * Content's reference data since M76 T76.2. D-003 made it the kernel's, on the
 * premise that "content types are the kernel's data model"; M72 T72.7 made
 * `ContentType` content's model, and `/me/onboarding`, which reads the tour,
 * moved into content with it. An instance without content has neither the
 * type nor the route: the editor a tour is written in is content's too.
 */

const SINCE = "1.0.0";

export const TOUR_FIELDS = [
  {
    key: "step_key",
    label: "Step key",
    // The stable identity of a step, and what progress is recorded against:
    // not the entry id, which is per locale and re-minted when the tour is
    // re-authored (T62.7 AC 6).
    type: "TEXT" as const,
  },
  { key: "step_body", label: "Step body", type: "RICHTEXT" as const },
  // A selector or route the panel attaches the coach-mark to. Opaque here.
  { key: "step_target", label: "Step target", type: "TEXT" as const },
  {
    key: "step_feature",
    label: "Step feature flag",
    // The feature a step is about: a step pointing at a surface the instance
    // switched off is left out of the tour (T62.7 AC 4).
    type: "TEXT" as const,
  },
];

export const tourFields = defineReferenceData({
  key: "onboarding.tour-fields",
  owner: "content",
  description: "The four fields a tour step is written with.",
  since: SINCE,
  converge: ["type"],
  default: ["label"],
  rows: () => TOUR_FIELDS.map(({ key, label, type }) => ({ key, fields: { type, label } })),
  store: tableStore({
    table: (tx) => tx.contentFieldDefinition,
    keyColumn: "key",
    fields: ["type", "label"],
  }),
});

const tourTypeStore: ReferenceStore = {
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
          fields: type.fields.map((link) => link.field.key),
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
    await linkFields(tx, type.id, row.fields.fields as string[]);
  },
  async update(tx, key, fields) {
    const { fields: linked, ...columns } = fields;
    const type = await tx.contentType.update({ where: { key }, data: columns });
    if (linked) await linkFields(tx, type.id, linked as string[]);
  },
};

/** Link the named fields in order; a link that exists keeps its settings. */
async function linkFields(
  tx: Parameters<ReferenceStore["create"]>[0],
  contentTypeId: string,
  keys: readonly string[],
) {
  const definitions = await tx.contentFieldDefinition.findMany({
    where: { key: { in: [...keys] } },
  });
  const idOf = new Map(definitions.map((definition) => [definition.key, definition.id]));
  for (const [sortOrder, key] of keys.entries()) {
    const fieldId = idOf.get(key);
    if (!fieldId) throw new Error(`The tour names a field that does not exist: ${key}`);
    await tx.contentTypeField.upsert({
      where: { contentTypeId_fieldId: { contentTypeId, fieldId } },
      update: {},
      create: { contentTypeId, fieldId, sortOrder },
    });
  }
}

export const tourType = defineReferenceData({
  key: "onboarding.tour-type",
  owner: "content",
  description: "The tour's content type: a collection, not routable, one entry per step.",
  dependsOn: ["onboarding.tour-fields"],
  since: SINCE,
  // A collection, so reordering the tour is a drag in the panel; not routable,
  // because a coach-mark has no URL and no place in a sitemap.
  converge: ["kind", "isRoutable"],
  default: ["name", "fields"],
  rows: () => [
    {
      key: TOUR_TYPE_KEY,
      fields: {
        kind: "COLLECTION",
        isRoutable: false,
        name: "Tour",
        fields: TOUR_FIELDS.map((field) => field.key),
      },
    },
  ],
  store: tourTypeStore,
});
