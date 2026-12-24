import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";

/**
 * Upload policy repository (M36 T36.1a).
 *
 * Instance-wide (D36.3), so no organisation filter: a policy is part of the
 * model of an upload the way a content type is part of the model of an entry.
 */

export function findUploadPolicyById(id: string) {
  return prisma.uploadPolicy.findUnique({ where: { id } });
}

export function findUploadPolicyByKey(key: string) {
  return prisma.uploadPolicy.findUnique({ where: { key } });
}

/** Every policy, by key — the boot-time and config-validation lookup. */
export function listUploadPolicies() {
  return prisma.uploadPolicy.findMany({ orderBy: { key: "asc" } });
}

export async function listUploadPoliciesPage(options: {
  filter?: Prisma.UploadPolicyWhereInput;
  orderBy?: Prisma.UploadPolicyOrderByWithRelationInput[];
  skip: number;
  take: number;
}) {
  const where = options.filter ?? {};
  const [rows, total] = await Promise.all([
    prisma.uploadPolicy.findMany({
      where,
      orderBy: options.orderBy ?? [{ key: "asc" }],
      skip: options.skip,
      take: options.take,
    }),
    prisma.uploadPolicy.count({ where }),
  ]);
  return { rows, total };
}

export function createUploadPolicy(data: Prisma.UploadPolicyCreateInput) {
  return prisma.uploadPolicy.create({ data });
}

export function updateUploadPolicy(id: string, data: Prisma.UploadPolicyUpdateInput) {
  return prisma.uploadPolicy.update({ where: { id }, data });
}

export function deleteUploadPolicy(id: string) {
  return prisma.uploadPolicy.delete({ where: { id } });
}

/** How many assets record this policy — what a deletion has to answer for. */
export function countAssetsForPolicy(id: string) {
  return prisma.asset.count({ where: { uploadPolicyId: id } });
}

/** The same count for a page of policies at once; a policy with no asset is absent. */
export async function countAssetsByPolicy(ids: string[]): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const rows = await prisma.asset.groupBy({
    by: ["uploadPolicyId"],
    where: { uploadPolicyId: { in: ids } },
    _count: { _all: true },
  });
  return new Map(rows.map((row) => [row.uploadPolicyId!, row._count._all]));
}

/** One configuration naming a policy — what a deletion has to name back. */
export interface PolicyReference {
  /** `content_field`, `form_field` or `ugc_context`. */
  kind: string;
  /** The definition's key, or the content type's. */
  key: string;
  label: string;
}

/**
 * Everything that names this policy key (M36 T36.1b AC3).
 *
 * Three sources, because there are exactly three places a policy can be named:
 * a content field definition, a form field definition, and a content type's UGC
 * attachment context. Read in one query per source rather than by loading every
 * definition and filtering in JavaScript — the JSON path is indexable and the
 * number of definitions is not bounded by anything.
 */
export async function findPolicyReferences(key: string): Promise<PolicyReference[]> {
  const [contentFields, formFields, ugcTypes] = await Promise.all([
    prisma.contentFieldDefinition.findMany({
      where: { config: { path: ["uploadPolicyKey"], equals: key } },
      select: { key: true, label: true },
    }),
    prisma.formFieldDefinition.findMany({
      where: { config: { path: ["uploadPolicyKey"], equals: key } },
      select: { key: true, label: true },
    }),
    prisma.contentType.findMany({
      where: { config: { path: ["ugc", "uploadPolicyKey"], equals: key } },
      select: { key: true, name: true },
    }),
  ]);
  return [
    ...contentFields.map((row) => ({ kind: "content_field", key: row.key, label: row.label })),
    ...formFields.map((row) => ({ kind: "form_field", key: row.key, label: row.label })),
    ...ugcTypes.map((row) => ({ kind: "ugc_context", key: row.key, label: row.name })),
  ];
}
