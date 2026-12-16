import {
  defineReferenceData,
  type ReferenceFields,
  type ReferenceStore,
  type ReferenceTx,
} from "../../../data/reference/define.js";
import { FULL_WIDTH_SHAPE } from "./row-shapes.js";

/**
 * The layout presets a fresh instance starts from (M46 T46.2c; moved from
 * `prisma/seed/layout-templates.ts` in M71 T71.3).
 *
 * A preset is a starting point, not a fixture: the owner may rename it,
 * restructure it or throw it away, and a sync undoes none of it. A preset
 * deleted, soft deletes included, stays deleted (T71.3 AC5). The presets carry
 * shapes and no blocks: a block would name a content type this instance may
 * not have.
 *
 * The row counts the blocks an operator put in a preset, so a preset in use
 * reads as edited, and a newer shape never replaces rows that hold content.
 *
 * Content's, not the kernel's (M76 T76.2): `LayoutTemplate` is content's model
 * (M72 T72.7) and only content reads it, and D-003's rule is that a row is
 * owned by the domain that reads it. Every instance `QUARKINO_MODULES` can
 * select runs content (it names at least one of the core's modules, and
 * commerce and engagement depend on content), so every such instance still
 * gets the presets; what changed is whose they are. Only an app built in code
 * from a module outside the core alone runs without content, and it has no
 * layout screens either.
 */

export interface LayoutPreset {
  key: string;
  name: string;
  description: string;
  shapes: string[];
}

export const LAYOUT_PRESETS: LayoutPreset[] = [
  {
    key: "single-column",
    name: "Single column",
    description: "One full-width row per block — the composition every page had before layout.",
    shapes: [FULL_WIDTH_SHAPE],
  },
  {
    key: "hero-and-halves",
    name: "Hero and halves",
    description: "A full-width band, then two equal columns — the ordinary marketing page.",
    shapes: [FULL_WIDTH_SHAPE, "6-6"],
  },
  {
    key: "three-features",
    name: "Three features",
    description: "A full-width band over three equal columns, for a feature or product row.",
    shapes: [FULL_WIDTH_SHAPE, "4-4-4"],
  },
  {
    key: "content-with-sidebar",
    name: "Content with sidebar",
    description: "A wide main column beside a narrow one, for an article with a rail.",
    shapes: [FULL_WIDTH_SHAPE, "8-4"],
  },
];

/** The column widths of each preset shape. */
export const PRESET_WIDTHS: Record<string, number[]> = {
  "12": [12],
  "6-6": [6, 6],
  "4-4-4": [4, 4, 4],
  "8-4": [8, 4],
};

/** A preset's top-level rows, each with its columns, as a create's nested data. */
export function presetRows(shapes: readonly string[]) {
  return shapes.map((shape, index) => ({
    shape,
    sortOrder: index,
    columns: {
      create: (PRESET_WIDTHS[shape] ?? [12]).map((width, columnIndex) => ({
        width,
        sortOrder: columnIndex,
      })),
    },
  }));
}

async function presetsByKey(tx: ReferenceTx, keys: readonly string[]) {
  // Soft-deleted rows COUNT: a preset somebody deleted has had a decision made about it.
  return tx.layoutTemplate.findMany({
    where: { key: { in: [...keys] } },
    include: {
      rows: {
        where: { parentBlockId: null },
        orderBy: { sortOrder: "asc" },
        include: { columns: { select: { _count: { select: { blocks: true } } } } },
      },
    },
  });
}

const presetStore: ReferenceStore = {
  async read(tx, keys) {
    const presets = await presetsByKey(tx, keys);
    return new Map<string, ReferenceFields>(
      presets.map((preset) => [
        preset.key,
        {
          isSeeded: preset.isSeeded,
          name: preset.name,
          description: preset.description,
          shapes: preset.rows.map((row) => row.shape),
          blocks: preset.rows
            .flatMap((row) => row.columns)
            .reduce((sum, column) => sum + column._count.blocks, 0),
        },
      ]),
    );
  },
  async create(tx, row) {
    await tx.layoutTemplate.create({
      data: {
        key: row.key,
        name: row.fields.name as string,
        description: row.fields.description as string,
        isSeeded: true,
        rows: { create: presetRows(row.fields.shapes as string[]) },
      },
    });
  },
  async update(tx, key, fields) {
    const { shapes, blocks: _blocks, ...columns } = fields;
    const preset = await tx.layoutTemplate.update({
      where: { key },
      data: columns,
      select: { id: true },
    });
    if (shapes) {
      // Only an untouched preset gets here, and an untouched one holds no
      // blocks (they are part of what "untouched" measures).
      await tx.layoutTemplateRow.deleteMany({
        where: { templateId: preset.id, parentBlockId: null },
      });
      await tx.layoutTemplate.update({
        where: { id: preset.id },
        data: { rows: { create: presetRows(shapes as string[]) } },
      });
    }
  },
};

export const layoutPresets = defineReferenceData({
  key: "layout.presets",
  owner: "content",
  description: "The layout presets a page can start from: shapes, never blocks.",
  since: "1.0.0",
  converge: ["isSeeded"],
  default: ["name", "description", "shapes", "blocks"],
  rows: () =>
    LAYOUT_PRESETS.map((preset) => ({
      key: preset.key,
      fields: {
        isSeeded: true,
        name: preset.name,
        description: preset.description,
        shapes: preset.shapes,
        blocks: 0,
      },
    })),
  store: presetStore,
});
