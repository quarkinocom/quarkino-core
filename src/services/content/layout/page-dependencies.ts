import {
  dependencyToken as kernelDependencyToken,
  KERNEL_PAGE_DEPENDENCY_KINDS,
  type InvalidationMode,
  type PageDependencyDefinition,
} from "../../../lib/cache/content-page-cache.js";

/**
 * Every input a composed page embeds (M46 T46.3b).
 *
 * ## Why this is a list and not a set of hooks
 *
 * A composed page depends on far more than its entry: the blocks in it, the
 * entries it references, the terms it is classified under, the content type
 * whose config decides half the payload's shape, and the settings baked into
 * its SEO. A cache that busts only on the entry serves stale pages nobody can
 * explain, and the obvious fix — a hook per input — is a list that goes stale
 * the first time somebody adds a field to the payload. It goes stale SILENTLY,
 * which is the part that matters: nothing fails, the pages are just wrong.
 *
 * So the dependency set is DERIVED WHILE ASSEMBLING. The assembler records what
 * it touched, the recorded set is written to a reverse index beside the cached
 * page, and a write to anything at all asks the index which pages named it.
 * There is one invalidation entry point and no per-input hook, which is what
 * makes a future input impossible to forget: the code that reads it records it,
 * because reading and recording are the same call.
 *
 * ## The kinds are declared, and each says why the payload depends on it
 *
 * The kind is a namespace in the index rather than a behaviour — nothing
 * branches on it — so adding one is a string and not a code path. Declaring
 * them anyway is what makes the list reviewable: "which inputs does a page
 * depend on" should be answerable by reading one file.
 */

/**
 * How a write to an input invalidates the pages that named it: `hard` drops the
 * body, `stale` keeps it and marks it. The split, and why it is by fan-out, is
 * written beside the type in the kernel's index (`content-page-cache.ts`),
 * which declares the kinds it owns there too (M76 T76.2, #1319).
 */
export type { InvalidationMode } from "../../../lib/cache/content-page-cache.js";

export const PAGE_DEPENDENCY_KINDS = {
  entry: {
    reason: "the entry whose page this is — its title, slug, status, fields and SEO",
    // Narrow, and often a publish or an unpublish. Serving the old body even
    // once after content is taken down is a disclosure rather than a delay.
    invalidation: "hard",
  },
  block: {
    reason: "a block in the composition; its data and its placement are both in the payload",
    invalidation: "hard",
  },
  reference: {
    reason: "an entry referenced by this one, resolved into the payload as a summary",
    invalidation: "hard",
  },
  term: {
    reason: "a taxonomy term the entry is classified under; its name and slug are in the payload",
    // WIDE. A term can name every page in a section, which is the case
    // stale-while-revalidate exists for.
    invalidation: "stale",
  },
  taxonomy: {
    reason:
      "a vocabulary a classified entry's terms belong to: its own settings and its removal, which the terms alone do not say",
    invalidation: "stale",
  },
  spec_form: {
    reason:
      "the spec sheet's structure (form, groups, keys, units, options and their translations), by form key",
    // Wide by construction: every entry the form applies to.
    invalidation: "stale",
  },
  content_type: {
    reason: "the content type, whose config decides which sections the payload even has",
    // Wide by construction: every entry of the type.
    invalidation: "stale",
  },
  // The inputs the kernel owns, declared beside its index (M76 T76.2, #1319):
  // an asset resolved into a URL, and a setting baked into the payload. The
  // assembler records them as it records its own; the kernel's writes bust them.
  ...KERNEL_PAGE_DEPENDENCY_KINDS,
} as const satisfies Record<string, PageDependencyDefinition>;

export type PageDependencyKind = keyof typeof PAGE_DEPENDENCY_KINDS;

/** How a write to this input invalidates — see `InvalidationMode`. */
export function invalidationModeFor(kind: PageDependencyKind): InvalidationMode {
  return PAGE_DEPENDENCY_KINDS[kind].invalidation;
}

/**
 * What one assembly touched.
 *
 * A plain set of `kind:id` strings. The collector is deliberately dumb — it has
 * no idea what the kinds MEAN — because the moment it does, adding an input
 * means teaching it something, and "teaching it something" is the step that
 * gets skipped.
 */
export class PageDependencySet {
  private readonly seen = new Set<string>();

  add(kind: PageDependencyKind, id: string | null | undefined): void {
    if (!id) return;
    this.seen.add(`${kind}:${id}`);
  }

  addMany(kind: PageDependencyKind, ids: Iterable<string | null | undefined>): void {
    for (const id of ids) this.add(kind, id);
  }

  /** The `kind:id` tokens, which are the index keys the page is filed under. */
  tokens(): string[] {
    return [...this.seen];
  }

  get size(): number {
    return this.seen.size;
  }
}

/**
 * The index key one dependency is filed under.
 *
 * Takes a declared kind rather than any string. A future input adds its kind to
 * the map above — one line, with the reason — and the compiler then names every
 * place that has to know about it, which is cheaper than discovering the
 * omission from a stale page.
 */
export function dependencyToken(kind: PageDependencyKind, id: string): string {
  return kernelDependencyToken(kind, id);
}
