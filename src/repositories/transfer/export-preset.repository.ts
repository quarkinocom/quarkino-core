import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";

/**
 * Persistence for export column presets (M57 T57.7, #376).
 *
 * ## Every read is keyed by OWNER, in the query, not after it
 *
 * There is no `findById(id)` here, and that absence is the design. A preset is
 * private (AC4), so "fetch it and then check the owner" is one forgotten
 * `if` away from a disclosure — and the disclosure it leaks is somebody's
 * column set, which is a small thing that names a large one: which exporters
 * exist and which of their columns another operator finds interesting.
 *
 * So the owner travels into the `where` on every read, and a preset belonging
 * to somebody else is indistinguishable from one that never existed. That is
 * what makes AC4's **404 rather than 403** the natural answer instead of a
 * choice the caller has to remember to make.
 */

export interface ExportPresetRow {
  id: string;
  ownerId: string;
  exporterKey: string;
  name: string;
  columnKeys: Prisma.JsonValue;
  createdAt: Date;
  updatedAt: Date;
}

const selectPreset = {
  id: true,
  ownerId: true,
  exporterKey: true,
  name: true,
  columnKeys: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.ExportColumnPresetSelect;

/** One preset, only if this owner has it. */
export async function findPresetForOwner(
  id: string,
  ownerId: string,
): Promise<ExportPresetRow | null> {
  return prisma.exportColumnPreset.findFirst({ where: { id, ownerId }, select: selectPreset });
}

/**
 * This owner's presets, newest first, optionally for one exporter.
 *
 * Not paginated: the ceiling is what one person chose to save for themselves,
 * and a list contract on a surface whose realistic maximum is a dozen rows
 * would be paperwork. If that stops being true it becomes a list like any
 * other — `listVisibleViewsPage` is next door and shows the shape.
 */
export async function listPresetsForOwner(
  ownerId: string,
  exporterKey?: string,
): Promise<ExportPresetRow[]> {
  return prisma.exportColumnPreset.findMany({
    where: { ownerId, ...(exporterKey ? { exporterKey } : {}) },
    orderBy: { createdAt: "desc" },
    select: selectPreset,
  });
}

export async function createPreset(data: {
  ownerId: string;
  exporterKey: string;
  name: string;
  columnKeys: readonly string[];
}): Promise<ExportPresetRow> {
  return prisma.exportColumnPreset.create({
    data: { ...data, columnKeys: [...data.columnKeys] },
    select: selectPreset,
  });
}

/**
 * Rename a preset or replace its columns, only if this owner has it.
 *
 * `updateMany` rather than `update`, because `update` takes a unique `where`
 * and a unique `where` cannot carry the owner — which would mean reading first
 * and trusting the gap between the read and the write. The count says whether
 * anything matched, and the caller turns 0 into the same 404 a missing row
 * gets.
 */
export async function updatePresetForOwner(
  id: string,
  ownerId: string,
  data: { name?: string; columnKeys?: readonly string[] },
): Promise<number> {
  const result = await prisma.exportColumnPreset.updateMany({
    where: { id, ownerId },
    data: {
      ...(data.name === undefined ? {} : { name: data.name }),
      ...(data.columnKeys === undefined ? {} : { columnKeys: [...data.columnKeys] }),
    },
  });
  return result.count;
}

/** Delete a preset, only if this owner has it. Returns how many rows went. */
export async function deletePresetForOwner(id: string, ownerId: string): Promise<number> {
  const result = await prisma.exportColumnPreset.deleteMany({ where: { id, ownerId } });
  return result.count;
}
