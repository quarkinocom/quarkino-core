import { prisma } from "../../database/prisma.js";
import { defineRecordSpec, type RecordSpec } from "../../recipes/define.js";
import { foreign, without } from "../../recipes/records.js";
import { entryPurgeBlockers } from "../../repositories/content/entry-purge.repository.js";
import { systemAccessFor } from "../authz/admin-access.js";
import { whereForOrg } from "../authz/scope.js";
import { deleteMenuForAdmin } from "../menu/menu-admin.service.js";
import { deleteItemForAdmin } from "../menu/menu-item-admin.service.js";
import { ROOT_ORGANIZATION_ID } from "../organization/constants.js";
import { deleteSpecFormForAdmin } from "../spec/spec-admin.service.js";
import { deleteTaxonomyForAdmin } from "../taxonomy/taxonomy-admin.service.js";
import { deleteTermForAdmin } from "../taxonomy/term-admin.service.js";
import { removeContentFieldDef } from "./content-field-admin.service.js";
import { detachFieldFromType, removeContentType } from "./content-type-admin.service.js";
import { deleteEntryForAdmin, purgeDeletedEntry } from "./entry-admin.service.js";

/**
 * How removal reads back and takes back a recipe's rows of content's models
 * (M71 T71.8; M76 D76.9), contributed by the content module through
 * `recipeRecords`: its fields and types, entries, menus, taxonomies and spec
 * sheets, whichever unit's kind wrote them (a product is an entry).
 */

const access = () => systemAccessFor(ROOT_ORGANIZATION_ID);

export const CONTENT_RECIPE_RECORDS: readonly RecordSpec[] = [
  defineRecordSpec({
    model: "ContentFieldDefinition",
    snapshot: async (id) =>
      without(await prisma.contentFieldDefinition.findUnique({ where: { id } })),
    remove: (id) => removeContentFieldDef(id, access()),
  }),
  defineRecordSpec({
    model: "ContentType",
    snapshot: async (id) => without(await prisma.contentType.findUnique({ where: { id } })),
    dependents: async (id, removal) => {
      // Every entry counts, the trash's too: the recipe's own are purged by
      // the time the type is reached, so any left are somebody else's.
      const [entries, fields] = await Promise.all([
        prisma.entry.count({ where: { contentTypeId: id } }),
        prisma.contentTypeField.findMany({ where: { contentTypeId: id }, select: { id: true } }),
      ]);
      if (entries > 0) return `has ${entries} entries`;
      const attached = foreign(
        "ContentTypeField",
        fields.map((field) => field.id),
        removal,
      );
      return attached > 0 ? `holds ${attached} fields the recipe is not removing` : null;
    },
    remove: (id) => removeContentType(id),
  }),
  defineRecordSpec({
    model: "ContentTypeField",
    snapshot: async (id) => without(await prisma.contentTypeField.findUnique({ where: { id } })),
    // The recipe's own entries are gone by now, since they came after the
    // type; any left hold values under this field, and would lose it.
    dependents: async (id) => {
      const row = await prisma.contentTypeField.findUnique({
        where: { id },
        select: { contentTypeId: true },
      });
      const entries = row
        ? await prisma.entry.count({ where: { contentTypeId: row.contentTypeId } })
        : 0;
      return entries > 0 ? `its type has ${entries} entries` : null;
    },
    remove: async (_id, row) => {
      await detachFieldFromType(String(row.contentTypeId), String(row.fieldId), access(), {
        typeIsGoing: true,
      });
    },
  }),
  defineRecordSpec({
    model: "Entry",
    // With its blocks: editing a page's hero is editing the page.
    snapshot: async (id) => {
      const row = await prisma.entry.findFirst({
        where: { id, ...whereForOrg("own_org", ROOT_ORGANIZATION_ID) },
        include: { blocks: { orderBy: [{ columnId: "asc" }, { sortOrder: "asc" }] } },
      });
      if (!row || row.deletedAt) return null;
      const { blocks, ...entry } = row;
      return {
        ...without(entry, [
          "viewCount",
          "trendingScore",
          "trendingBasis",
          "trendingComputedAt",
          "unitsSold",
          "favouriteCount",
          "ratingHundredths",
          "likeCount",
          "dislikeCount",
        ]),
        blocks: blocks.map((block) => without(block)),
      };
    },
    // Asked before anything moves, so an entry with a review is kept whole
    // rather than sent to the trash and then refused its purge.
    dependents: async (id) => {
      const blockers = await entryPurgeBlockers(id);
      const what = Object.entries(blockers).map(([kind, count]) => `${count} ${kind}`);
      return what.length > 0 ? `has ${what.join(", ")}` : null;
    },
    // To the trash and out of it, as an operator would: the trash is where
    // an operator's deletions wait, and nobody is waiting for these.
    remove: async (id) => {
      await deleteEntryForAdmin(id, access());
      await purgeDeletedEntry(id, access());
    },
  }),
  defineRecordSpec({
    model: "Menu",
    snapshot: async (id) => without(await prisma.menu.findUnique({ where: { id } })),
    dependents: async (id, removal) => {
      const items = await prisma.menuItem.findMany({ where: { menuId: id }, select: { id: true } });
      const added = foreign(
        "MenuItem",
        items.map((item) => item.id),
        removal,
      );
      return added > 0 ? `holds ${added} items the recipe is not removing` : null;
    },
    remove: async (id) => {
      await deleteMenuForAdmin(id);
    },
  }),
  defineRecordSpec({
    model: "MenuItem",
    snapshot: async (id) => without(await prisma.menuItem.findUnique({ where: { id } })),
    dependents: async (id, removal) => {
      const children = await prisma.menuItem.findMany({
        where: { parentId: id },
        select: { id: true },
      });
      const added = foreign(
        "MenuItem",
        children.map((child) => child.id),
        removal,
      );
      return added > 0 ? `holds ${added} items the recipe is not removing` : null;
    },
    remove: async (id, row) => {
      await deleteItemForAdmin(String(row.menuId), id);
    },
  }),
  defineRecordSpec({
    model: "Taxonomy",
    snapshot: async (id) => without(await prisma.taxonomy.findUnique({ where: { id } })),
    dependents: async (id, removal) => {
      const terms = await prisma.term.findMany({ where: { taxonomyId: id }, select: { id: true } });
      const added = foreign(
        "Term",
        terms.map((term) => term.id),
        removal,
      );
      return added > 0 ? `holds ${added} terms the recipe is not removing` : null;
    },
    remove: (id) => deleteTaxonomyForAdmin(id, access()),
  }),
  defineRecordSpec({
    model: "Term",
    snapshot: async (id) => without(await prisma.term.findUnique({ where: { id } })),
    dependents: async (id, removal) => {
      const [children, tagged] = await Promise.all([
        prisma.term.findMany({ where: { parentId: id }, select: { id: true } }),
        prisma.entryTerm.count({ where: { termId: id, entry: { deletedAt: null } } }),
      ]);
      const added = foreign(
        "Term",
        children.map((child) => child.id),
        removal,
      );
      if (added > 0) return `holds ${added} terms the recipe is not removing`;
      return tagged > 0 ? `tags ${tagged} entries` : null;
    },
    remove: async (id, row) => {
      await deleteTermForAdmin(String(row.taxonomyId), id, access());
    },
  }),
  defineRecordSpec({
    model: "SpecForm",
    // With its groups and keys, which belong to it: a relabelled key is an
    // edit of the sheet.
    snapshot: async (id) => {
      const form = await prisma.specForm.findUnique({
        where: { id },
        include: {
          groups: {
            orderBy: { sortOrder: "asc" },
            include: { keys: { orderBy: { sortOrder: "asc" } } },
          },
        },
      });
      if (!form) return null;
      const { groups, ...row } = form;
      return {
        ...without(row),
        groups: groups.map(({ keys, ...group }) => ({
          ...without(group),
          keys: keys.map((key) => without(key)),
        })),
      };
    },
    dependents: async (id) => {
      // An entry's filled-in sheet would lose its values with the form.
      const filled = await prisma.entrySpec.count({ where: { specFormId: id } });
      return filled > 0 ? `${filled} entries fill it in` : null;
    },
    remove: (id) => deleteSpecFormForAdmin(id, access()),
  }),
];
