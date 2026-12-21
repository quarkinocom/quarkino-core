import {
  entryReaderCheck,
  findReadableEntry,
  type EntryReader,
  type ReadableRow,
} from "./content-read.service.js";
import {
  findContentTypeById,
  findContentTypeByKey,
} from "../../repositories/content/content-type.repository.js";
import {
  findBreadcrumbNode,
  findBreadcrumbNodes,
  findEntryBySlug,
} from "../../repositories/content/entry.repository.js";
import { hasReferenceEdge } from "../../repositories/content/entry-reference.repository.js";
import {
  ancestorsOf,
  findTaxonomyByKey,
  findTermBySlug,
  listTermIdsForEntry,
} from "../../repositories/taxonomy/taxonomy.repository.js";
import {
  readContentTypeConfig,
  type ContentTypeConfig,
} from "../../models/content/content-relations.config.js";
import { BadRequestError, NotFoundError } from "../../utils/app-error.js";
import { ancestorsOf as entryAncestorsOf, hierarchyConfigFor } from "./entry-hierarchy.service.js";
import { localeOrDefault } from "../i18n/locale-settings.js";

/**
 * Breadcrumb / trail resolution (M14 T14.4). An entry reachable from several
 * parents (a Program from its Country hub AND its Method pillar; an article from
 * a category, tag, or author) yields the correct ancestor trail for the path the
 * visitor took, with a deterministic default.
 *
 *   - default: climb the primary parent field (`config.breadcrumbParentField`,
 *     falling back to `config.inheritsFrom.fieldKey`).
 *   - `?via=<typeKey>:<slug>`: climb an alternate REFERENCE ancestor the entry
 *     actually references.
 *   - `?via=term:<taxonomyKey>/<slug>`: use the taxonomy term breadcrumb (T13).
 *
 * Trails are published-only, cycle-safe, and depth-bounded. With a reader, every
 * parent also passes the reader's gate (F-653): a trail names only entries the
 * reader could open. Walking up from the entry, the first parent that fails —
 * a draft, a deleted row, a role-restricted row, a members-only row, another
 * storefront's row — CUTS the trail: the nodes below it stay, and it and
 * everything above it go. A hidden parent's title is never in the answer, and
 * neither is the title of anything it hangs from.
 */

const MAX_BREADCRUMB_DEPTH = 8;

export interface BreadcrumbNode {
  kind: "entry" | "term";
  /** content-type key (entry) or taxonomy key (term). */
  key: string;
  slug: string;
  title: string;
}

export interface BreadcrumbResult {
  trail: BreadcrumbNode[];
}

export interface BreadcrumbOptions {
  via?: string;
  locale?: string;
  /**
   * The public reader (F-054, F-653): the entry, a `via` ancestor, and every
   * parent the trail names must be ones they may read. Absent only for an
   * editor's preview, whose parents are filtered to published and unrestricted
   * rows and no further.
   */
  reader?: EntryReader;
  /**
   * The caller has already decided the entry itself — the composed page reads
   * it first, and may be serving its teaser to a reader the gate refuses — so
   * only the parents pass the reader's gate here.
   */
  entryAlreadyRead?: boolean;
}

/** May the trail name this (published, unrestricted) parent? Always, without a reader. */
type ParentCheck = (row: ReadableRow) => Promise<boolean>;

const ANY_PARENT: ParentCheck = () => Promise.resolve(true);

/** The published entry, through the reader's gate when there is a reader. */
function findTrailEntry(typeId: string, slug: string, locale: string, reader?: EntryReader) {
  return reader
    ? findReadableEntry(typeId, slug, locale, reader)
    : findEntryBySlug(typeId, slug, locale, { publishedOnly: true });
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** The REFERENCE field to climb for the default trail (breadcrumb, else inherit). */
function primaryParentField(config: ContentTypeConfig): string | undefined {
  return config.breadcrumbParentField ?? config.inheritsFrom?.fieldKey;
}

/**
 * Climb from `startId` up the primary-parent chain, root-first and INCLUDING the
 * start node. Stops at a draft/deleted ancestor, one the reader may not read, a
 * cycle, or the depth cap.
 */
async function climbEntries(startId: string, mayName: ParentCheck): Promise<BreadcrumbNode[]> {
  const typeCache = new Map<string, Awaited<ReturnType<typeof findContentTypeById>>>();
  const getType = async (id: string) => {
    if (!typeCache.has(id)) typeCache.set(id, await findContentTypeById(id));
    return typeCache.get(id) ?? null;
  };

  const nodes: BreadcrumbNode[] = [];
  const seen = new Set<string>();
  let currentId: string | null = startId;
  for (let depth = 0; currentId && depth <= MAX_BREADCRUMB_DEPTH; depth += 1) {
    if (seen.has(currentId)) break; // cycle
    seen.add(currentId);
    const node = await findBreadcrumbNode(currentId, { publishedOnly: true });
    if (!node) break; // draft / deleted / restricted ancestor → stop the trail here
    if (!(await mayName(node))) break; // members-only / another storefront's → the same
    nodes.unshift({ kind: "entry", key: node.typeKey, slug: node.slug, title: node.title });

    const type = await getType(node.contentTypeId);
    const field = type ? primaryParentField(readContentTypeConfig(type.config)) : undefined;
    const next = field ? asRecord(node.data)[field] : undefined;
    currentId = typeof next === "string" && next ? next : null;
  }
  return nodes;
}

/**
 * The breadcrumb nodes for a list of ancestor ids, root first, published only.
 *
 * ONE query for the whole chain rather than the per-row climb `climbEntries`
 * does — which is the difference the materialised path buys, and the reason
 * this is a separate function rather than a flag on the old one. An ancestor
 * that is draft, deleted, or not the reader's to read TRUNCATES the trail from
 * that point up, exactly as the climb does: a hidden hub must not name itself
 * in a breadcrumb, and the descendants below it stay (F-396).
 */
async function breadcrumbNodesFor(
  ancestorIds: string[],
  mayName: ParentCheck,
): Promise<BreadcrumbNode[]> {
  if (ancestorIds.length === 0) return [];
  const rows = await findBreadcrumbNodes(ancestorIds, { publishedOnly: true });
  const byId = new Map(rows.map((row) => [row.id, row]));
  const out: BreadcrumbNode[] = [];
  // From the nearest parent up, as the climb walks, so the cut keeps the nodes
  // below the hole and drops the hole and everything above it (F-396).
  for (const id of [...ancestorIds].reverse()) {
    const row = byId.get(id);
    // Truncate rather than skip: a trail with a hole in it claims a parentage
    // that is not there, and a shorter trail is the honest answer.
    if (!row || !(await mayName(row))) break;
    out.unshift({ kind: "entry", key: row.typeKey, slug: row.slug, title: row.title });
  }
  return out;
}

export async function getBreadcrumb(
  typeKey: string,
  slug: string,
  opts: BreadcrumbOptions = {},
): Promise<BreadcrumbResult> {
  const locale = await localeOrDefault(opts.locale);
  const type = await findContentTypeByKey(typeKey);
  if (!type) throw new NotFoundError({ messageKey: "content.not_found" });
  const entry = await findTrailEntry(
    type.id,
    slug,
    locale,
    opts.entryAlreadyRead ? undefined : opts.reader,
  );
  if (!entry) throw new NotFoundError({ messageKey: "content.not_found" });
  const self: BreadcrumbNode = { kind: "entry", key: typeKey, slug, title: entry.title };
  const mayName = opts.reader ? entryReaderCheck(opts.reader) : ANY_PARENT;

  // --- default: the entry's own ancestor chain ------------------------------
  if (!opts.via) {
    // A type with a real tree gets its trail FROM the tree (M44 T44.5b). The
    // reference-field climb below is what breadcrumbs were derived from before
    // a tree existed, and it stays for every type that still has no parent
    // edge — which is why a flat type's breadcrumbs are byte-identical to what
    // they were (AC5).
    const hierarchy = hierarchyConfigFor(type.config);
    if (hierarchy.enabled) {
      const ancestors = await entryAncestorsOf(entry.id);
      const nodes = await breadcrumbNodesFor(
        ancestors.map((a) => a.id),
        mayName,
      );
      return { trail: [...nodes, self] };
    }

    const field = primaryParentField(readContentTypeConfig(type.config));
    const parentId = field ? asRecord(entry.data)[field] : undefined;
    const ancestors =
      typeof parentId === "string" && parentId ? await climbEntries(parentId, mayName) : [];
    return { trail: [...ancestors, self] };
  }

  // --- via = term:<taxonomyKey>/<slug> -------------------------------------
  if (opts.via.startsWith("term:")) {
    const rest = opts.via.slice("term:".length);
    const slash = rest.indexOf("/");
    if (slash < 0) throw new BadRequestError({ messageKey: "content.breadcrumb_via_term_invalid" });
    const taxonomyKey = rest.slice(0, slash);
    const termSlug = rest.slice(slash + 1);

    const taxonomy = await findTaxonomyByKey(taxonomyKey);
    if (!taxonomy || !taxonomy.isActive)
      throw new BadRequestError({ messageKey: "content.breadcrumb_via_taxonomy_unknown" });
    const term = await findTermBySlug(taxonomy.id, termSlug);
    if (!term || !term.isActive)
      throw new BadRequestError({ messageKey: "content.breadcrumb_via_term_unknown" });

    const termIds = await listTermIdsForEntry(entry.id);
    if (!termIds.includes(term.id)) {
      throw new BadRequestError({ messageKey: "content.breadcrumb_not_classified" });
    }

    const ancestors = await ancestorsOf(term);
    const termNodes: BreadcrumbNode[] = [
      ...ancestors
        .filter((a) => a.isActive)
        .map((a) => ({ kind: "term" as const, key: taxonomyKey, slug: a.slug, title: a.name })),
      { kind: "term", key: taxonomyKey, slug: term.slug, title: term.name },
    ];
    return { trail: [...termNodes, self] };
  }

  // --- via = <typeKey>:<slug> (an alternate REFERENCE ancestor) ------------
  const colon = opts.via.indexOf(":");
  if (colon < 0) throw new BadRequestError({ messageKey: "content.breadcrumb_via_type_invalid" });
  const ancestorTypeKey = opts.via.slice(0, colon);
  const ancestorSlug = opts.via.slice(colon + 1);

  const ancestorType = await findContentTypeByKey(ancestorTypeKey);
  if (!ancestorType)
    throw new BadRequestError({ messageKey: "content.breadcrumb_via_type_unknown" });
  const ancestor = await findTrailEntry(ancestorType.id, ancestorSlug, locale, opts.reader);
  if (!ancestor) throw new BadRequestError({ messageKey: "content.breadcrumb_via_entry_unknown" });
  if (!(await hasReferenceEdge(entry.id, ancestor.id))) {
    throw new BadRequestError({ messageKey: "content.breadcrumb_no_ancestor_ref" });
  }

  const ancestorTrail = await climbEntries(ancestor.id, mayName);
  return { trail: [...ancestorTrail, self] };
}
