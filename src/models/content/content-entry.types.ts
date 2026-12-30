import type { EntryStatus } from "../../generated/prisma/enums.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import type { ActorRef } from "../../services/actor/actor.js";

export interface EntryBlockDTO {
  id: string;
  blockTypeId: string;
  sortOrder: number;
  data: Record<string, unknown>;
  /** Who may see it, and from when (M63 T63.3, #475). Null = always, everybody. */
  requiresEntitlement: string | null;
  visibleFrom: string | null;
  visibleUntil: string | null;
}

export interface EntryReferenceDTO {
  toEntryId: string;
  fieldKey: string;
  sortOrder: number;
}

export interface EntryDTO {
  id: string;
  contentTypeId: string;
  title: string;
  slug: string;
  /** Public url-key derived from the title, stable after publish (M28 D5). */
  urlEncode: string;
  /** The entry above it in its type's tree; null at the top, and in a type without a tree. */
  parentId: string | null;
  /** Its address on the site; null when its type has no pages, or it is a template. */
  path: string | null;
  /** Sisterhood group linking this entry's per-locale translations (M28 D4). */
  translationGroupId: string;
  locale: string;
  status: EntryStatus;
  data: Record<string, unknown>;
  seo: Record<string, unknown> | null;
  sortOrder: number;
  publishedAt: string | null;
  /** Set on a soft-deleted entry, which only the trash view lists (#1103). */
  deletedAt: string | null;
  scheduledPublishAt: string | null;
  scheduledUnpublishAt: string | null;
  /** Set while the piece is pinned, in every language of it (#222). */
  pinnedAt: string | null;
  pinnedOrder: number | null;
  pinnedUntil: string | null;
  authorId: string | null;
  /** The resolved author (#545); null when the entry has none. */
  author: ActorRef | null;
  /** Role ids this entry is restricted to; empty means no restriction (T33.3b). */
  visibleToRoleIds: string[];
  /** A starting point to duplicate from, never content (M52 T52.8). */
  isTemplate: boolean;
  /**
   * Where this entry was copied from, and who copied it (M45 T45.1d).
   *
   * A recorded value rather than a link: the origin may be gone, and "made from
   * an entry that no longer exists" is the true answer. `duplicatedBy` resolves
   * through the same actor map the author does, so a deleted account renders as
   * a tombstone rather than a bare id.
   */
  duplicatedFromEntryId: string | null;
  duplicatedBy: ActorRef | null;
  /**
   * Which of this entry's fields a machine wrote and no person has since
   * touched (M45 T45.2d, D45.3).
   *
   * On the entry payload rather than behind a second request, because "which
   * fields on this page still need a human" is the question an editor asks
   * while looking at the page (T45.2e AC9). Empty is the ordinary answer.
   */
  machineFields: MachineFieldRef[];
  blocks: EntryBlockDTO[];
  references: EntryReferenceDTO[];
  createdAt: string;
  updatedAt: string;
  /** `updatedAt` as the token a change sends back (#95). */
  version: string;
}

/** One field a machine wrote, and what it was made from. */
export interface MachineFieldRef {
  fieldPath: string;
  sourceLocale: string;
  sourceRevision: number;
  providerKey: string;
  /**
   * True when THIS field's source value has changed since it was produced
   * (T45.2e) — compared per field by digest, not per entry by revision.
   */
  stale: boolean;
}

export interface CreateEntryBody {
  contentTypeId: string;
  title: string;
  slug: string;
  locale?: string;
  data: Record<string, unknown>;
  seo?: Record<string, unknown> | null;
  sortOrder?: number;
  /** Create this entry as a translation of `translationOf`, joining its group (M28 D4). */
  translationOf?: string;
  /** Create it as a template — a starting point, never content (M52 T52.8). */
  isTemplate?: boolean;
  /** Role ids this entry is restricted to; empty or absent means no restriction (T33.3b). */
  visibleToRoleIds?: string[];
}

export interface UpdateEntryBody {
  /** The version the change is based on (#95). */
  version?: string;
  title?: string;
  slug?: string;
  data?: Record<string, unknown>;
  seo?: Record<string, unknown> | null;
  sortOrder?: number;
  /** Convert to or from a template. Refused while PUBLISHED (M52 T52.8 AC 6). */
  isTemplate?: boolean;
  /** Role ids this entry is restricted to; an empty array clears the restriction (T33.3b). */
  visibleToRoleIds?: string[];
}

export interface ListEntriesQuery extends ListQueryInput {
  contentTypeId?: string;
  status?: EntryStatus;
  /** Templates only, real entries only, or (absent) both — M52 T52.8 AC 7. */
  isTemplate?: boolean;
  /** Entries written in one language (#93). */
  locale?: string;
  q?: string;
  /** The trash: deleted entries only, or live and deleted together (#1103). */
  deleted?: "only" | "include";
}

export interface EntryListResult {
  entries: EntryDTO[];
  total: number;
  page: number;
  pageSize: number;
}
