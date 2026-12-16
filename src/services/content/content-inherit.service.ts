import { findContentTypeById } from "../../repositories/content/content-type.repository.js";
import {
  findEntryForInherit,
  type InheritEntry,
} from "../../repositories/content/entry.repository.js";
import { readContentTypeConfig } from "../../models/content/content-relations.config.js";
import { BadRequestError } from "../../utils/app-error.js";
import type { ContentTypeWithFields } from "../../repositories/content/content-type.repository.js";

/**
 * Content inheritance / override (M14 T14.3). A content type may declare
 * `config.inheritsFrom.fieldKey` — a REFERENCE field naming a *parent* entry.
 * An entry then stores only its **overrides**; its effective content is the
 * parent's effective content deep-merged with the child's own data (e.g. a
 * Program inheriting a Method, overriding only country-specific fields).
 *
 * Merge rule (pinned by tests):
 *   - A child key **overrides** the parent when it is present AND not
 *     null/undefined (an explicit empty string counts as an override).
 *   - Two plain objects are deep-merged; arrays and scalars **replace**.
 *   - A missing or null child value **inherits** the parent's.
 * Resolution is bounded by {@link MAX_INHERIT_DEPTH} and a cycle-guard set, so a
 * malformed chain terminates instead of looping.
 */

export const MAX_INHERIT_DEPTH = 5;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Deep-merge `child` over `parent` per the documented override rule. */
export function mergeInherited(
  parent: Record<string, unknown>,
  child: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...parent };
  for (const [key, childValue] of Object.entries(child)) {
    if (childValue === null || childValue === undefined) continue; // inherit
    const parentValue = out[key];
    out[key] =
      isPlainObject(parentValue) && isPlainObject(childValue)
        ? mergeInherited(parentValue, childValue)
        : childValue; // arrays + scalars (incl. "") replace
  }
  return out;
}

function asRecord(value: unknown): Record<string, unknown> {
  return isPlainObject(value) ? value : {};
}

export interface InheritContext {
  getType: (id: string) => Promise<ContentTypeWithFields | null>;
  getEntry: (id: string) => Promise<InheritEntry | null>;
}

/** The parent-entry id an entry inherits from, or null if it declares no parent. */
async function parentIdOf(entry: InheritEntry, ctx: InheritContext): Promise<string | null> {
  const type = await ctx.getType(entry.contentTypeId);
  const fieldKey = type ? readContentTypeConfig(type.config).inheritsFrom?.fieldKey : undefined;
  if (!fieldKey) return null;
  const value = asRecord(entry.data)[fieldKey];
  return typeof value === "string" && value ? value : null;
}

/**
 * The effective (merged) `data` for an entry: the parent's effective data with
 * the child's overrides applied. Cycle- and depth-safe.
 */
export async function resolveEffectiveData(
  entry: InheritEntry,
  ctx: InheritContext,
  seen: ReadonlySet<string> = new Set(),
  depth = 0,
): Promise<Record<string, unknown>> {
  const own = asRecord(entry.data);
  if (depth >= MAX_INHERIT_DEPTH || seen.has(entry.id)) return own;

  const parentId = await parentIdOf(entry, ctx);
  if (!parentId) return own;

  const parent = await ctx.getEntry(parentId);
  if (!parent) return own; // parent missing/unpublished → render own (publish guard blocks going live)

  const parentEffective = await resolveEffectiveData(
    parent,
    ctx,
    new Set([...seen, entry.id]),
    depth + 1,
  );
  return mergeInherited(parentEffective, own);
}

/**
 * A per-request memoized context that loads types + entries (published or not).
 *
 * 🔴 Both caches hold the PROMISE rather than the resolved value (#1140).
 * Holding the value memoizes nothing for a caller that arrives while the first
 * read is in flight, and a list resolves its whole page concurrently — so one
 * context shared by twenty rows of one type still asked for that type twenty
 * times. The same applies to a shared parent: twenty children of one inherited
 * parent read it once, not twenty times.
 */
export function inheritContext(opts: { publishedOnly: boolean }): InheritContext {
  const types = new Map<string, Promise<ContentTypeWithFields | null>>();
  const entries = new Map<string, Promise<InheritEntry | null>>();
  return {
    async getType(id) {
      let pending = types.get(id);
      if (!pending) {
        pending = findContentTypeById(id);
        types.set(id, pending);
      }
      return (await pending) ?? null;
    },
    async getEntry(id) {
      let pending = entries.get(id);
      if (!pending) {
        pending = findEntryForInherit(id, { publishedOnly: opts.publishedOnly });
        entries.set(id, pending);
      }
      return (await pending) ?? null;
    },
  };
}

export interface InheritanceBreakdown {
  own: Record<string, unknown>;
  inherited: Record<string, unknown>;
  effective: Record<string, unknown>;
}

/**
 * Admin editor view: the entry's `own` data, what it would `inherited` from its
 * parent chain, and the `effective` merge. Uses whatever context is given
 * (admins pass a non-published context to preview inheritance while authoring).
 */
export async function resolveInheritanceBreakdown(
  entry: InheritEntry,
  ctx: InheritContext,
): Promise<InheritanceBreakdown> {
  const own = asRecord(entry.data);
  const parentId = await parentIdOf(entry, ctx);
  const parent = parentId ? await ctx.getEntry(parentId) : null;
  const inherited =
    parent && parent.id !== entry.id
      ? await resolveEffectiveData(parent, ctx, new Set([entry.id]), 1)
      : {};
  return { own, inherited, effective: mergeInherited(inherited, own) };
}

/**
 * Write-time cycle guard: rejects setting `newParentId` as the inheritance
 * parent of `entryId` when the parent chain already leads back to the entry
 * (A → B → A) or to itself. Uses the admin context (any status) and the depth
 * cap so a pre-existing bad chain can't loop it.
 */
export async function assertNoInheritanceCycle(
  entryId: string,
  newParentId: string,
): Promise<void> {
  const ctx = inheritContext({ publishedOnly: false });
  let currentId: string | null = newParentId;
  for (let depth = 0; currentId && depth <= MAX_INHERIT_DEPTH; depth += 1) {
    if (currentId === entryId) {
      throw new BadRequestError({ messageKey: "content.inherit_cycle" });
    }
    const current: InheritEntry | null = await ctx.getEntry(currentId);
    if (!current) return;
    currentId = await parentIdOf(current, ctx);
  }
}
