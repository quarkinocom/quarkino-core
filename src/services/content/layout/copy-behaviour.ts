import { SCHEMA_DIR, readSchemaSources } from "../../../data/models/schema-source.js";

/**
 * What a copy does with every model M46 adds (D46.3).
 *
 * M45 T45.1b duplicates an entry, and a duplicate that carried the entry's
 * blocks but not the rows they sit in would produce a page that is structurally
 * empty and looks fine in the panel until somebody opens it. The two milestones
 * therefore have a real ordering dependency — and the way to stop that being a
 * coordination promise between two sessions is to make FORGETTING it fail.
 *
 * So M46 declares, and M45 reads. `test/unit/layout-copy-behaviour.test.ts`
 * parses the M46 range of `prisma/schema/` and fails naming any model in
 * it that has not answered here. The order is then safe in both directions: if
 * M46 lands first, M45 finds the declarations waiting; if M45 lands first, M46
 * cannot merge without adding them, because its own test says so. Neither
 * session has to know what the other did.
 *
 * ## The shape is `history/registry.ts` and `scoped-tables.ts`, deliberately
 *
 * A third question asked of the same schema, asked the same way: every model
 * listed, every answer carrying its reason, and a test patrolling the edges. A
 * duplicator with a `switch` statement over model names inside it is the thing
 * this replaces — it works, and it is invisible to the milestone that adds the
 * ninth model.
 */

/** What happens to a model's rows when the record that owns them is duplicated. */
export type CopyDisposition =
  /** The rows are recreated under the copy, with fresh ids. */
  | "clone"
  /** The copy points at the SAME rows. Nothing is recreated. */
  | "share"
  /** The copy gets none. */
  | "skip";

export interface CopyBehaviourDefinition {
  readonly copy: CopyDisposition;
  /** Why. Required — an unexplained disposition is indistinguishable from a default nobody chose. */
  readonly reason: string;
  /**
   * The model whose copy drags this one along, or `null` when a copier reaches
   * these rows directly.
   *
   * A duplicator needs the ORDER as much as the disposition: a column cannot be
   * cloned before the row it belongs to exists, and expressing that as a parent
   * link means M45 derives the order rather than hard-coding one that this
   * milestone can invalidate.
   */
  readonly via: string | null;
}

export const COPY_BEHAVIOUR = {
  EntryRow: {
    copy: "clone",
    via: "Entry",
    reason:
      "the structure IS the page. A duplicate that carried the blocks but not the rows would put every block back in its own full-width row — a page that reads as intact and lays out as something nobody designed.",
  },
  EntryColumn: {
    copy: "clone",
    via: "EntryRow",
    reason:
      "a column carries the width, and the width is the half of the layout the row does not hold. Cloning rows without columns would produce rows with no place to put a block.",
  },
  LayoutTemplate: {
    copy: "share",
    via: null,
    reason:
      "a template is a reusable artefact of the INSTANCE, not a property of any page. Duplicating an entry that was built from one must not mint a second copy of the template — that is how an instance ends up with fourteen templates called 'Landing (copy)' and no way to tell which is the real one.",
  },
  LayoutTemplateRow: {
    copy: "share",
    via: "LayoutTemplate",
    reason:
      "part of the template it belongs to, and shared for the same reason. Applying a template CLONES its rows into `EntryRow`, which is a different operation from duplicating an entry.",
  },
  LayoutTemplateColumn: {
    copy: "share",
    via: "LayoutTemplateRow",
    reason: "part of the template it belongs to — see `LayoutTemplateRow`.",
  },
  LayoutTemplateBlock: {
    copy: "share",
    via: "LayoutTemplateColumn",
    reason:
      "part of the template it belongs to. Its `data` is a DEFAULT rather than content: an applied copy of it lives on the resulting `EntryBlock`, and editing that copy must never reach back to the template.",
  },
} as const satisfies Record<string, CopyBehaviourDefinition>;

export type CopyBehaviourModel = keyof typeof COPY_BEHAVIOUR;

/** The declaration for a model, or undefined when it has not answered. */
export function copyBehaviour(model: string): CopyBehaviourDefinition | undefined {
  return Object.prototype.hasOwnProperty.call(COPY_BEHAVIOUR, model)
    ? COPY_BEHAVIOUR[model as CopyBehaviourModel]
    : undefined;
}

/**
 * The models declared between M46's BEGIN and END banners in the Prisma schema.
 *
 * Read from the schema rather than restated here, because a list restated is a
 * list that can disagree with the thing it describes. The banners bound the
 * range so a model appended by a LATER milestone is not silently attributed to
 * this one — which would fail that milestone's merge for a rule it never agreed
 * to.
 */
export function modelsAddedByM46(schemaPath: string = SCHEMA_DIR): string[] {
  const source = readSchemaSources(schemaPath);
  const begin = source.indexOf("// Page composition & layout (M46) — BEGIN");
  const end = source.indexOf("// Page composition & layout (M46) — END");
  if (begin < 0 || end < 0 || end < begin) {
    throw new Error(
      "copy-behaviour: the M46 BEGIN/END banners are missing from prisma/schema/ — " +
        "the range that decides which models must declare a copy behaviour cannot be read",
    );
  }
  return [...source.slice(begin, end).matchAll(/^model\s+(\w+)\s*\{/gm)].map((m) => m[1]!);
}
