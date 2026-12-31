import type { Taxonomy, Term } from "../../generated/prisma/client.js";
import { toPictureDto, type PictureDto, type PicturedAsset } from "../media/media-view.js";

/** A taxonomy without its terms — used for list responses. */
export interface TaxonomySummary {
  id: string;
  key: string;
  name: string;
  description: string | null;
  hierarchical: boolean;
  contentTypeKeys: string[];
  isActive: boolean;
  /** Where its term pages live, over the instance's `term_path_pattern`; null keeps that. */
  pathPattern: string | null;
  createdAt: string;
  updatedAt: string;
}

/** One assembled term tree node (admin shape — raw icon/image ids). */
export interface TermNode {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  iconSlug: string | null;
  imageAssetId: string | null;
  specFormId: string | null;
  metadata: unknown;
  depth: number;
  sortOrder: number;
  isActive: boolean;
  children: TermNode[];
}

export interface TaxonomyDetail extends TaxonomySummary {
  terms: TermNode[];
}

export function toTaxonomySummary(t: Taxonomy): TaxonomySummary {
  return {
    id: t.id,
    key: t.key,
    name: t.name,
    description: t.description,
    hierarchical: t.hierarchical,
    contentTypeKeys: t.contentTypeKeys,
    isActive: t.isActive,
    pathPattern: t.pathPattern,
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
  };
}

/** Map one term row to a childless node (children filled by the assembler). */
export function toTermNode(term: Term): TermNode {
  return {
    id: term.id,
    name: term.name,
    slug: term.slug,
    description: term.description,
    iconSlug: term.iconSlug,
    imageAssetId: term.imageAssetId,
    specFormId: term.specFormId,
    metadata: term.metadata,
    depth: term.depth,
    sortOrder: term.sortOrder,
    isActive: term.isActive,
    children: [],
  };
}

/**
 * Assemble a flat term list into an ordered tree (adjacency list → nested).
 * `activeOnly` drops disabled terms *and their whole subtree*. Output preserves
 * `sortOrder` per level.
 */
export function buildTermTree(terms: Term[], activeOnly = false): TermNode[] {
  const visible = activeOnly ? terms.filter((t) => t.isActive) : terms;
  const nodes = new Map<string, TermNode>();
  for (const term of visible) nodes.set(term.id, toTermNode(term));

  const roots: TermNode[] = [];
  for (const term of visible) {
    const node = nodes.get(term.id);
    if (!node) continue;
    const parent = term.parentId ? nodes.get(term.parentId) : undefined;
    if (term.parentId && !parent) continue; // parent filtered out → hide with it
    if (parent) parent.children.push(node);
    else roots.push(node);
  }

  const sortRec = (list: TermNode[]) => {
    list.sort((a, b) => a.sortOrder - b.sortOrder);
    for (const n of list) sortRec(n.children);
  };
  sortRec(roots);
  return roots;
}

export function toTaxonomyDetail(taxonomy: Taxonomy, terms: Term[]): TaxonomyDetail {
  return { ...toTaxonomySummary(taxonomy), terms: buildTermTree(terms) };
}

// --- public read (frontend contract) --------------------------------------

/** An icon-package slug, or an uploaded picture in every size it has. */
export interface PublicTermIcon extends Partial<PictureDto> {
  slug?: string;
}

export interface PublicTermNode {
  name: string;
  slug: string;
  description: string | null;
  icon: PublicTermIcon | null;
  metadata: unknown;
  count: number;
  children: PublicTermNode[];
}

export interface PublicTaxonomy {
  key: string;
  name: string;
  hierarchical: boolean;
  terms: PublicTermNode[];
}

function resolveTermIcon(
  term: Term,
  baseUrl: string,
  pictures: ReadonlyMap<string, PicturedAsset>,
): PublicTermIcon | null {
  const picture = pictures.get(term.imageAssetId ?? "");
  if (picture) return toPictureDto(picture, baseUrl);
  if (term.iconSlug) return { slug: term.iconSlug };
  return null;
}

/** One public term node (active only, icon resolved, entry count attached). */
export function toPublicTermNode(
  term: Term,
  baseUrl: string,
  counts: Map<string, number>,
  /** The assets the terms' images name, by id. */
  pictures: ReadonlyMap<string, PicturedAsset>,
): PublicTermNode {
  return {
    name: term.name,
    slug: term.slug,
    description: term.description,
    icon: resolveTermIcon(term, baseUrl, pictures),
    metadata: term.metadata,
    count: counts.get(term.id) ?? 0,
    children: [],
  };
}

/** Assemble the active term tree into the public contract (ordered, icon+count). */
export function toPublicTaxonomy(
  taxonomy: Taxonomy,
  terms: Term[],
  baseUrl: string,
  counts: Map<string, number>,
  pictures: ReadonlyMap<string, PicturedAsset>,
): PublicTaxonomy {
  const active = terms.filter((t) => t.isActive);
  const activeIds = new Set(active.map((t) => t.id));
  const nodes = new Map<string, PublicTermNode>();
  for (const t of active) nodes.set(t.id, toPublicTermNode(t, baseUrl, counts, pictures));

  const roots: PublicTermNode[] = [];
  const sorted = [...active].sort((a, b) => a.sortOrder - b.sortOrder);
  for (const t of sorted) {
    const node = nodes.get(t.id);
    if (!node) continue;
    // A term whose parent is inactive/absent is hidden along with that ancestor.
    if (t.parentId && !activeIds.has(t.parentId)) continue;
    const parent = t.parentId ? nodes.get(t.parentId) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  return {
    key: taxonomy.key,
    name: taxonomy.name,
    hierarchical: taxonomy.hierarchical,
    terms: roots,
  };
}
