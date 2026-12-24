import { entryTitlesInOrganization } from "../../repositories/content/entry.repository.js";
import { findTermNames } from "../../repositories/taxonomy/taxonomy.repository.js";
import { resolveField } from "../../i18n/translatable.js";
import { resolveAdminActors } from "../actor/actor.js";
import type { OrgScope } from "../authz/actions.js";
import type { Viewer } from "../authz/visibility.js";
import { getDefaultLocale } from "../i18n/locale-settings.js";
import { loadEntityTranslations } from "../i18n/translation-store.js";

/**
 * What the records a back-office row points at are called (#222).
 *
 * A collection's member, a campaign's target: the row stores a type and an id,
 * and an operator reads a name. One read per type for a whole page, so naming
 * a list never costs a request, or a query, per row.
 *
 * 🔒 A name is a read of the record, so it is answered by the record's own
 * rules and not by the list's: an entry of another organisation, or kept for
 * roles this operator lacks, is null, and so is a person to an operator who
 * may not read accounts. Curating a list grants no address book.
 */

export type NamedRecordType = "entry" | "term" | "user";

export interface RecordRef {
  type: NamedRecordType;
  id: string;
}

export interface NameReader {
  organizationId: string;
  orgScope: OrgScope;
  viewer: Viewer;
  /** Whether the operator holds `users.view`: without it no person is named. */
  mayReadUsers: boolean;
  /** The language a term is named in; an entry's title is in the entry's own. */
  locale: string;
}

/** The name of each record, or null: gone, or not this operator's to read. */
export async function recordNames(
  refs: readonly RecordRef[],
  reader: NameReader,
): Promise<(ref: RecordRef) => string | null> {
  const idsOf = (type: NamedRecordType) => [
    ...new Set(refs.filter((ref) => ref.type === type).map((ref) => ref.id)),
  ];
  const [entry, term, user] = await Promise.all([
    entryTitlesInOrganization(idsOf("entry"), reader),
    termNames(idsOf("term"), reader.locale),
    reader.mayReadUsers ? userNames(idsOf("user")) : new Map<string, string>(),
  ]);
  const names = { entry, term, user };
  return ({ type, id }) => names[type].get(id) ?? null;
}

async function termNames(ids: string[], locale: string): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const [rows, translations, defaultLocale] = await Promise.all([
    findTermNames(ids),
    loadEntityTranslations("term", ids),
    getDefaultLocale(),
  ]);
  return new Map(
    rows.map(({ id, name }) => [
      id,
      resolveField(name, translations.get(id) ?? {}, "name", locale, defaultLocale),
    ]),
  );
}

async function userNames(ids: string[]): Promise<Map<string, string>> {
  const actors = await resolveAdminActors(ids);
  // An erased account has no name: the tombstone's wording is the client's.
  return new Map([...actors.values()].filter((a) => !a.deleted).map((a) => [a.id, a.displayName]));
}
