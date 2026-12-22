import { prisma } from "../../database/prisma.js";

/**
 * Which of content's definitions name a field set (M58 T58.4, #193): the
 * content fields and the spec keys a set is applied to. Content's since M76
 * T76.2 (#1288), with the admin surface that re-applies a set to them; the
 * sets themselves stay the kernel's (`repositories/fields/field-set.repository.ts`),
 * because an attachment group binds one too.
 */

/** Every content field definition that named this set — the re-apply fan-out. */
export function findContentFieldsUsingSet(fieldSetKey: string) {
  return prisma.contentFieldDefinition.findMany({ where: { fieldSetKey } });
}

/** …and every spec key. Both are queried by COLUMN, which is why it is one. */
export function findSpecKeysUsingSet(fieldSetKey: string) {
  return prisma.specKey.findMany({ where: { fieldSetKey } });
}

export function countDefinitionsUsingSet(fieldSetKey: string) {
  return Promise.all([
    prisma.contentFieldDefinition.count({ where: { fieldSetKey } }),
    prisma.specKey.count({ where: { fieldSetKey } }),
  ]).then(([content, spec]) => content + spec);
}

/** The keys of the spec forms these spec keys sit in (F-347): the sheets a set edit changes. */
export async function formKeysOfSpecKeys(specKeyIds: string[]): Promise<string[]> {
  if (specKeyIds.length === 0) return [];
  const rows = await prisma.specKey.findMany({
    where: { id: { in: specKeyIds } },
    select: { group: { select: { form: { select: { key: true } } } } },
  });
  return [...new Set(rows.map((row) => row.group.form.key))];
}
