import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";

/** FieldSet — the named, reusable shapes (M58 T58.4, #193). */

export interface FieldSetScalarData {
  key?: string;
  name?: string;
  description?: string | null;
  members?: Prisma.InputJsonValue;
  isActive?: boolean;
}

export async function listFieldSets(
  includeInactive = false,
  {
    skip,
    take,
    filter,
    orderBy,
  }: {
    skip: number;
    take: number;
    /** The list contract's date range and sort (#544 T544.2). */
    filter?: Prisma.FieldSetWhereInput;
    orderBy?: Prisma.FieldSetOrderByWithRelationInput[];
  } = { skip: 0, take: 50 },
) {
  const where = { ...(filter ?? {}), ...(includeInactive ? {} : { isActive: true }) };
  const [rows, total] = await prisma.$transaction([
    prisma.fieldSet.findMany({ where, orderBy: orderBy ?? { key: "asc" }, skip, take }),
    prisma.fieldSet.count({ where }),
  ]);
  return { rows, total };
}

export function findFieldSetByKey(key: string) {
  return prisma.fieldSet.findUnique({ where: { key } });
}

export function findFieldSetById(id: string) {
  return prisma.fieldSet.findUnique({ where: { id } });
}

export function createFieldSet(data: FieldSetScalarData & { key: string; name: string }) {
  return prisma.fieldSet.create({
    data: {
      key: data.key,
      name: data.name,
      description: data.description ?? null,
      members: data.members ?? [],
      isActive: data.isActive ?? true,
    },
  });
}

export function updateFieldSet(id: string, data: FieldSetScalarData) {
  return prisma.fieldSet.update({
    where: { id },
    data: {
      ...(data.key !== undefined ? { key: data.key } : {}),
      ...(data.name !== undefined ? { name: data.name } : {}),
      ...(data.description !== undefined ? { description: data.description } : {}),
      ...(data.members !== undefined ? { members: data.members } : {}),
      ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
    },
  });
}

export function deleteFieldSet(id: string) {
  return prisma.fieldSet.delete({ where: { id } });
}
