import { prisma } from "../../database/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";
import type { FormFieldType } from "../../generated/prisma/enums.js";

export interface FieldDefinitionWriteData {
  key?: string;
  label?: string;
  type?: FormFieldType;
  placeholder?: string | null;
  helpText?: string | null;
  options?: Prisma.InputJsonValue | null;
  config?: Prisma.InputJsonValue | null;
  requiredByDefault?: boolean;
  minLength?: number | null;
  maxLength?: number | null;
  isActive?: boolean;
}

/** Only the fields present are written — `undefined` leaves a column untouched. */
function toWriteData(
  data: FieldDefinitionWriteData,
): Prisma.FormFieldDefinitionUncheckedUpdateInput {
  return {
    ...(data.key !== undefined ? { key: data.key } : {}),
    ...(data.label !== undefined ? { label: data.label } : {}),
    ...(data.type !== undefined ? { type: data.type } : {}),
    ...(data.placeholder !== undefined ? { placeholder: data.placeholder } : {}),
    ...(data.helpText !== undefined ? { helpText: data.helpText } : {}),
    ...(data.options !== undefined ? { options: data.options ?? Prisma.JsonNull } : {}),
    ...(data.config !== undefined ? { config: data.config ?? Prisma.JsonNull } : {}),
    ...(data.requiredByDefault !== undefined ? { requiredByDefault: data.requiredByDefault } : {}),
    ...(data.minLength !== undefined ? { minLength: data.minLength } : {}),
    ...(data.maxLength !== undefined ? { maxLength: data.maxLength } : {}),
    ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
  };
}

/**
 * One page of the reusable field catalogue (#823).
 *
 * `$transaction` rather than two awaits, and ONE `where` for both halves: a
 * `total` counted from a different predicate than the rows is the same silent
 * truncation #531 exists to refuse, one axis over.
 */
export async function listFieldDefinitionsPage({
  skip,
  take,
  filter,
  orderBy,
}: {
  skip: number;
  take: number;
  /** The list contract's date range and sort, plus this list's own dimensions. */
  filter?: Prisma.FormFieldDefinitionWhereInput;
  orderBy?: Prisma.FormFieldDefinitionOrderByWithRelationInput[];
}) {
  const where = filter ?? {};
  const [rows, total] = await prisma.$transaction([
    prisma.formFieldDefinition.findMany({
      where,
      orderBy: orderBy ?? { createdAt: "asc" },
      skip,
      take,
    }),
    prisma.formFieldDefinition.count({ where }),
  ]);
  return { rows, total };
}

export function findFieldDefinitionById(id: string) {
  return prisma.formFieldDefinition.findUnique({ where: { id } });
}

export function findFieldDefinitionByKey(key: string) {
  return prisma.formFieldDefinition.findUnique({ where: { key } });
}

export function findFieldDefinitionsByIds(ids: string[]) {
  return prisma.formFieldDefinition.findMany({ where: { id: { in: ids } } });
}

export function createFieldDefinition(
  data: Required<Pick<FieldDefinitionWriteData, "key" | "label" | "type">> &
    FieldDefinitionWriteData,
) {
  return prisma.formFieldDefinition.create({
    data: {
      key: data.key,
      label: data.label,
      type: data.type,
      placeholder: data.placeholder ?? null,
      helpText: data.helpText ?? null,
      options: data.options ?? Prisma.JsonNull,
      config: data.config ?? Prisma.JsonNull,
      requiredByDefault: data.requiredByDefault ?? false,
      minLength: data.minLength ?? null,
      maxLength: data.maxLength ?? null,
      isActive: data.isActive ?? true,
    },
  });
}

export function updateFieldDefinition(id: string, data: FieldDefinitionWriteData) {
  return prisma.formFieldDefinition.update({ where: { id }, data: toWriteData(data) });
}

export function deleteFieldDefinition(id: string) {
  return prisma.formFieldDefinition.delete({ where: { id } });
}

export function countAssignmentsForField(fieldId: string) {
  return prisma.formField.count({ where: { fieldId } });
}

/**
 * The forms of one organisation that carry a question, newest assignment order
 * first by title. Bounded: a question on thousands of forms answers its first
 * `take` and the real `total`.
 */
export async function findFormsUsingField(fieldId: string, organizationId: string, take: number) {
  const where = { fieldId, form: { organizationId } };
  const [rows, total] = await Promise.all([
    prisma.formField.findMany({
      where,
      orderBy: [{ form: { title: "asc" } }, { id: "asc" }],
      take,
      select: {
        required: true,
        sortOrder: true,
        form: { select: { id: true, slug: true, title: true, status: true } },
      },
    }),
    prisma.formField.count({ where }),
  ]);
  return { rows, total };
}
