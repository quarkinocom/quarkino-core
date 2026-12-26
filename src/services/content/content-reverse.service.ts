import {
  entryReaderGate,
  findReadableEntry,
  type EntryReaderGate,
} from "./content-read.service.js";
import { findContentTypeByKey } from "../../repositories/content/content-type.repository.js";
import { type PublicEntrySummary } from "../../repositories/content/entry.repository.js";
import { listPublishedReferrers } from "../../repositories/content/entry-reference.repository.js";
import { readContentTypeConfig } from "../../models/content/content-relations.config.js";
import { NotFoundError } from "../../utils/app-error.js";
import type { ContentTypeWithFields } from "../../repositories/content/content-type.repository.js";
import { localeOrDefault } from "../i18n/locale-settings.js";

/**
 * Public reverse-relation resolution (M14 T14.2). A content type declares named
 * `reverseRelations` in its `config`; this resolves one of them for a target
 * entry into a paginated list of the PUBLISHED entries that reference it — e.g.
 * the articles authored by an Author, the Programs using a Method. Both the target
 * and the referrers are entries this reader may open: a referrer they may not is
 * absent from the list and from its total (#336).
 *
 * An entry gated with the manner `teaser` is absent too. Its own page shows a
 * teaser to whoever has its address, and no public list names it to a reader
 * without the entitlement; this one is a public list.
 */

export interface ReverseListResult {
  relationKey: string;
  entries: PublicEntrySummary[];
  total: number;
  page: number;
  pageSize: number;
}

export interface ReverseOptions {
  page?: number;
  pageSize?: number;
  locale?: string;
}

export async function getReverseRelation(
  typeKey: string,
  slug: string,
  relationKey: string,
  opts: ReverseOptions = {},
  /**
   * The storefront's organisation, or null for the whole instance (#1106).
   * Another shop's target is the same 404 as one that does not exist.
   */
  storefront: string | null = null,
  /** The signed-in reader, whose entitlements open a members-only target (F-054). */
  userId: string | null = null,
): Promise<ReverseListResult> {
  const type = await findContentTypeByKey(typeKey);
  if (!type) throw new NotFoundError({ messageKey: "content.not_found" });

  const relation = readContentTypeConfig(type.config).reverseRelations?.find(
    (r) => r.key === relationKey,
  );
  if (!relation) throw new NotFoundError({ messageKey: "content.relation_not_found" });

  // The target must itself be a published, non-deleted entry — never expose the
  // reverse view of a draft.
  // …and one this reader may read (F-054): a members-only target's referrers are
  // the same 404 as its own page.
  const target = await findReadableEntry(type.id, slug, await localeOrDefault(opts.locale), {
    userId,
    storefront,
  });
  if (!target) throw new NotFoundError({ messageKey: "content.not_found" });

  const gate = await entryReaderGate(userId);
  const page = Math.max(opts.page ?? 1, 1);
  const pageSize = Math.min(Math.max(opts.pageSize ?? 20, 1), 100);

  const { items, total } = await listPublishedReferrers({
    toEntryId: target.id,
    fromTypeKey: relation.fromTypeKey,
    fromFieldKey: relation.fromFieldKey,
    skip: (page - 1) * pageSize,
    take: pageSize,
    storefront,
    readable: gate.sql("e"),
  });

  return { relationKey, entries: items, total, page, pageSize };
}

/**
 * Resolve EVERY declared reverse relation for a target entry, each as a small
 * first page (for the composed page read — T14.5). One query per relation.
 */
export async function getAllReverseRelations(
  type: ContentTypeWithFields,
  targetEntryId: string,
  /**
   * Who the lists are for (#336). Required, so that a page cannot be composed
   * without saying whose it is.
   */
  gate: EntryReaderGate,
  perRelation = 6,
  /** The storefront's organisation, or null for the whole instance (#1106). */
  storefront: string | null = null,
): Promise<Record<string, ReverseListResult>> {
  const relations = readContentTypeConfig(type.config).reverseRelations ?? [];
  const out: Record<string, ReverseListResult> = {};
  for (const relation of relations) {
    const { items, total } = await listPublishedReferrers({
      toEntryId: targetEntryId,
      fromTypeKey: relation.fromTypeKey,
      fromFieldKey: relation.fromFieldKey,
      skip: 0,
      take: perRelation,
      storefront,
      readable: gate.sql("e"),
    });
    out[relation.key] = {
      relationKey: relation.key,
      entries: items,
      total,
      page: 1,
      pageSize: perRelation,
    };
  }
  return out;
}
