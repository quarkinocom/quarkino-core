import { listLayoutByEntry } from "../../../repositories/content/entry-layout.repository.js";
import { readContentTypeConfig } from "../../../models/content/content-relations.config.js";
import type { PublicBlock } from "../content-view.js";

/**
 * The composition, in the shape the storefront renders (M46 T46.3a).
 *
 * ## Widths are responsive INTENT
 *
 * A `width` is grid units out of twelve and is the DESKTOP shape. Where a
 * `4-4-4` collapses into three stacked bands is the storefront's decision, and
 * nothing here is a pixel, a breakpoint or a media query. A client that treats
 * `width: 4` as "a third of the screen, always" is reading a promise this
 * payload does not make.
 *
 * ## Blocks are the SAME objects the flat list holds
 *
 * `layout` does not re-resolve anything. It arranges the already-resolved
 * `PublicBlock`s the entry payload carries, which is the whole reason assembly
 * stays a bounded number of queries no matter how many blocks a page has:
 * resolving each block's referenced data per block is the natural N+1 here, and
 * it grows with exactly the feature this milestone adds.
 *
 * ## `layout` is absent, not empty, for a type that never asked for it
 *
 * Layout is opt-in per content type (D46.1). A type nobody turned it on for
 * gets a payload with no `layout` key at all — byte-identical to the one it had
 * before this milestone — which is what makes "existing pages are unchanged"
 * provable rather than hoped for.
 */

export interface PublicLayoutColumn {
  /** Grid units out of twelve. Responsive intent — see this file's header. */
  width: number;
  blocks: PublicBlock[];
}

export interface PublicLayoutRow {
  /** The row's shape key, e.g. `6-6`. The widths below are its columns'. */
  shape: string;
  columns: PublicLayoutColumn[];
}

/** A block that contains rows of its own — the one nesting level (T46.1b). */
export interface PublicNestedBlock extends PublicBlock {
  rows: PublicLayoutRow[];
}

/**
 * Assemble an entry's composition from ONE read of its rows.
 *
 * Every row carries its owning entry regardless of depth, so a single indexed
 * query returns the whole tree and the shaping happens in memory. A query per
 * level is how a page payload becomes slow invisibly — it is fast on the
 * two-row page a developer tests with.
 */
export async function assembleLayout(
  entryId: string,
  blocks: readonly PublicBlock[],
): Promise<PublicLayoutRow[]> {
  const rows = await listLayoutByEntry(entryId);
  const byId = new Map(blocks.map((block) => [block.id, block]));

  // Nested rows, keyed by the container block that holds them. Built first so a
  // block's own rows are attached as it is placed.
  const nested = new Map<string, PublicLayoutRow[]>();
  for (const row of rows) {
    if (!row.parentBlockId) continue;
    const list = nested.get(row.parentBlockId) ?? [];
    list.push(shape(row, byId, null));
    nested.set(row.parentBlockId, list);
  }

  return rows.filter((row) => !row.parentBlockId).map((row) => shape(row, byId, nested));
}

/** Whether this content type's entries carry a `layout` at all (D46.1). */
export function layoutEnabledFor(config: unknown): boolean {
  return readContentTypeConfig(config).layout?.enabled === true;
}

interface StoredRow {
  shape: string;
  columns: { width: number; blocks: { id: string }[] }[];
}

function shape(
  row: StoredRow,
  byId: ReadonlyMap<string, PublicBlock>,
  nested: ReadonlyMap<string, PublicLayoutRow[]> | null,
): PublicLayoutRow {
  return {
    shape: row.shape,
    columns: row.columns.map((column) => ({
      width: column.width,
      blocks: column.blocks
        // A block the caller did not resolve is one the reader could not see —
        // an unpublished block in a public payload. Dropping it is right;
        // emitting a hole with an id in it would leak that it exists.
        .map((stored) => byId.get(stored.id))
        .filter((block): block is PublicBlock => block !== undefined)
        .map((block) => {
          const rows = nested?.get(block.id);
          return rows && rows.length > 0 ? { ...block, rows } : block;
        }),
    })),
  };
}
