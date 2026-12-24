import {
  contentTypeNames,
  entryTitles,
  priceListNames,
  termNames,
} from "../../repositories/records/record-names.repository.js";
import { resolveAdminActors } from "../actor/actor.js";
import type { AdminAccess } from "../authz/admin-access.js";

/**
 * What a record is called, from its type and its id (#222).
 *
 * A campaign's targets, a collection's members and a plan's product are stored
 * as ids, and a screen that shows them needs their names without one request a
 * row. This is the one place that answers: a page of references in, one query a
 * type, a name for each the READER may see. A record that is gone, belongs to
 * another organisation or is kept from the reader's roles has no name here, and
 * the caller answers `null` for all three alike.
 *
 * A type is added by a line in {@link NAMERS}.
 */

interface Named {
  id: string;
  name: string;
}

const NAMERS = {
  entry: entryTitles,
  term: (ids) => termNames(ids),
  /** Its id is the content type's key. */
  content_type: (ids) => contentTypeNames(ids),
  price_list: (ids) => priceListNames(ids),
  /** Named as the back office names a person; an erased account has no name. */
  user: async (ids) =>
    [...(await resolveAdminActors(ids)).values()]
      .filter((actor) => !actor.deleted)
      .map((actor) => ({ id: actor.id, name: actor.displayName })),
} satisfies Record<string, (ids: readonly string[], access: AdminAccess) => Promise<Named[]>>;

export type NamedRecordType = keyof typeof NAMERS;

export interface RecordRef {
  type: NamedRecordType;
  id: string;
}

/** The names of a page of references, for one reader: ask it with the reference. */
export async function resolveRecordNames(
  refs: readonly RecordRef[],
  access: AdminAccess,
): Promise<(ref: RecordRef) => string | null> {
  const idsOf = new Map<NamedRecordType, Set<string>>();
  for (const { type, id } of refs) {
    const ids = idsOf.get(type) ?? new Set<string>();
    idsOf.set(type, ids.add(id));
  }
  const names = new Map<NamedRecordType, Map<string, string>>();
  await Promise.all(
    [...idsOf].map(async ([type, ids]) => {
      const rows = await NAMERS[type]([...ids], access);
      names.set(type, new Map(rows.map((row) => [row.id, row.name])));
    }),
  );
  return ({ type, id }) => names.get(type)?.get(id) ?? null;
}
