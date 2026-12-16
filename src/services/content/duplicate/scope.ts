/**
 * What a duplicate carries, declared per concern (M45 T45.1a).
 *
 * A boolean `deep` flag would have been shorter and is the reason this exists:
 * "copy this product but not its prices" and "copy this page but not its
 * gallery" are both ordinary editorial requests, and neither is expressible as
 * a depth. So the caller names the concerns, every concern has a default, and
 * an unnamed concern takes its default rather than being quietly off.
 *
 * The concerns are the ones an operator can point at in the panel. They are NOT
 * a list of tables — which table each concern reaches is declared in
 * `model-copy.ts`, per model, by the milestone that owns it.
 */
export const COPY_CONCERNS = [
  /** The entry's own `data` and `seo` — everything the author typed into the form. */
  "fields",
  /** The composed body: the rows, the columns in them, and the blocks they hold. */
  "blocks",
  /** Taxonomy assignments. */
  "terms",
  /** The spec sheet: its form, its disable-lists and its answers. */
  "specs",
  /** Media values — an image, a gallery, an album. The ASSETS are shared, never re-uploaded. */
  "attachments",
  /** Reference and taxonomy field values — the edges to other entries. */
  "references",
  /** Authored per-currency prices. */
  "prices",
  /** Entries that name this one as their inheritance parent (D45.2). */
  "children",
] as const;

export type CopyConcern = (typeof COPY_CONCERNS)[number];

export type CopyScope = Readonly<Record<CopyConcern, boolean>>;

/**
 * Everything, because the request an editor makes is "duplicate this".
 *
 * The direction of the mistake decides the default: a copy that carried too
 * much is visible and one delete away, and a copy that quietly carried too
 * little looks complete and is discovered by a customer. D45.2 settles
 * `children` the same way and for the same reason.
 */
export const DEFAULT_COPY_SCOPE: CopyScope = Object.freeze({
  fields: true,
  blocks: true,
  terms: true,
  specs: true,
  attachments: true,
  references: true,
  prices: true,
  children: true,
});

/**
 * The scope a TRANSLATION asks for (T45.1c).
 *
 * A sister is a new row in the same group, not a new thing: it carries the
 * source's content as a starting draft and takes no children of its own —
 * a child's translation is its own act, and creating one here would mint an
 * unreviewed sister for every descendant of the entry somebody translated.
 */
export const TRANSLATION_COPY_SCOPE: CopyScope = Object.freeze({
  ...DEFAULT_COPY_SCOPE,
  children: false,
});

/** Fill a partial request from the defaults. An absent concern is never "off". */
export function resolveCopyScope(requested?: Partial<CopyScope> | null): CopyScope {
  if (!requested) return DEFAULT_COPY_SCOPE;
  const out: Record<CopyConcern, boolean> = { ...DEFAULT_COPY_SCOPE };
  for (const concern of COPY_CONCERNS) {
    const value = requested[concern];
    if (typeof value === "boolean") out[concern] = value;
  }
  return Object.freeze(out);
}
