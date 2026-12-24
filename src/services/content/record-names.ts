import {
  contentTypeNames,
  entryTitles,
  termNames,
} from "../../repositories/content/record-names.repository.js";
import { resolveAdminActors } from "../actor/actor.js";
import { resolveField } from "../../i18n/translatable.js";
import type { AdminAccess } from "../authz/admin-access.js";
import { getDefaultLocale } from "../i18n/locale-settings.js";
import { loadEntityTranslations } from "../i18n/translation-store.js";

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
 * 🔒 A person is named only to a reader who may read accounts: curating a rail
 * grants no address book.
 *
 * It names content's records and people. Another module reads it through
 * `modules/content/public/record-names.ts` and names its own records itself, as
 * a campaign does its price lists. A type is added by a line in {@link NAMERS}.
 */

/** Who asks for the names, and in which language. */
export interface NameReader extends AdminAccess {
  /** Whether the reader holds `users.view`. Absent, no person is named. */
  readonly mayReadUsers?: boolean;
  /** The language a term is named in; as it was written where absent. An entry's title is its own. */
  readonly locale?: string;
}

interface Named {
  id: string;
  name: string;
}

async function termNamesFor(ids: readonly string[], { locale }: NameReader): Promise<Named[]> {
  const rows = await termNames(ids);
  if (locale === undefined || rows.length === 0) return rows;
  const [translations, defaultLocale] = await Promise.all([
    loadEntityTranslations(
      "term",
      rows.map((row) => row.id),
    ),
    getDefaultLocale(),
  ]);
  return rows.map(({ id, name }) => ({
    id,
    name: resolveField(name, translations.get(id) ?? {}, "name", locale, defaultLocale),
  }));
}

const NAMERS = {
  entry: entryTitles,
  term: termNamesFor,
  /** Its id is the content type's key. */
  content_type: (ids) => contentTypeNames(ids),
  /** Named as the back office names a person; an erased account has no name. */
  user: async (ids, { mayReadUsers }) =>
    mayReadUsers === true
      ? [...(await resolveAdminActors(ids)).values()]
          .filter((actor) => !actor.deleted)
          .map((actor) => ({ id: actor.id, name: actor.displayName }))
      : [],
} satisfies Record<string, (ids: readonly string[], reader: NameReader) => Promise<Named[]>>;

export type NamedRecordType = keyof typeof NAMERS;

export interface RecordRef {
  type: NamedRecordType;
  id: string;
}

/** The names of a page of references, for one reader: ask it with the reference. */
export async function resolveRecordNames(
  refs: readonly RecordRef[],
  reader: NameReader,
): Promise<(ref: RecordRef) => string | null> {
  const idsOf = new Map<NamedRecordType, Set<string>>();
  for (const { type, id } of refs) {
    const ids = idsOf.get(type) ?? new Set<string>();
    idsOf.set(type, ids.add(id));
  }
  const names = new Map<NamedRecordType, Map<string, string>>();
  await Promise.all(
    [...idsOf].map(async ([type, ids]) => {
      const rows = await NAMERS[type]([...ids], reader);
      names.set(type, new Map(rows.map((row) => [row.id, row.name])));
    }),
  );
  return ({ type, id }) => names.get(type)?.get(id) ?? null;
}
