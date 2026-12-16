import { Prisma } from "../../../generated/prisma/client.js";
import { BadRequestError } from "../../../utils/app-error.js";
import { compileFilterTree } from "../content-filter.js";
import { defineFilter } from "./define.js";
import type { FilterDefinition } from "./types.js";

/**
 * The content list's filters (M44 T44.6b).
 *
 * ## Why the field tree is ONE filter and not many
 *
 * `?filter=` is an AND/OR tree over whichever keys the content type declares.
 * The set of fields is not known to this file and never can be — it is
 * whatever an operator configured — so "one declaration per field" would mean
 * generating declarations at runtime from the database, and a registry built
 * from data cannot have boot-time guards.
 *
 * One filter whose PARAMETER is the tree keeps both properties: the registry
 * stays static and checkable, and the tree stays as open as it was. The allowed
 * keys are still checked per request against the type's declared fields, which
 * is what made the old module injection-safe and is unchanged.
 */

const FILTER_TREE_SCHEMA = {
  type: "object",
  description:
    "An AND/OR tree of field predicates over the content type's declared fields. " +
    "`{ and: [...] } | { or: [...] } | { field, op, value }`, " +
    "op ∈ eq | ne | in | contains | gt | gte | lt | lte.",
  additionalProperties: true,
} as const;

/*
 * 🔴 There used to be a module-level `allowedFieldKeys` here, set by an exported
 * `withAllowedFilterFields(keys, work)` wrapper and restored in a `finally`
 * (#933).
 *
 * The reasoning was sound as far as it went — the allowed set is a property of
 * the REQUEST, not of the filter — and the conclusion did not follow. A
 * property of the request belongs in the request's own argument, and putting it
 * in module state made it invisible at the call site: `saveSearch` and
 * `resolveSavedSearch` both compiled outside the wrapper, got the empty set,
 * and refused every field predicate a content type declares. A saved search
 * could not hold a search, at save and at every run.
 *
 * The keys now arrive through `FilterAudience`, where the type system requires
 * them for any content-type surface. That is why this is a comment and not a
 * `_meta` rule: a rule would check that callers remember, and a required
 * argument means there is nothing to remember. Converting the seam found FOUR
 * call sites, two more than the issue named.
 */

export const contentFilters: FilterDefinition[] = [
  defineFilter({
    key: "fields",
    label: "Field values",
    surfaces: ["content_list"],
    contentTypes: "*",
    public: true,
    // The GIN index on `entries.data` is what serves a containment predicate
    // over the JSON document. A tree of `data ->> key` comparisons is the same
    // column and the same index, which is why this names it rather than
    // declaring itself unindexed.
    index: { kind: "index", name: "entries_data_gin_idx" },
    schema: FILTER_TREE_SCHEMA,
    parse: (raw) => {
      if (raw === null || raw === undefined) return { tree: null };
      if (typeof raw === "string") {
        try {
          return { tree: JSON.parse(raw) as unknown };
        } catch {
          throw new BadRequestError({ messageKey: "content.filter_expected_object" });
        }
      }
      return { tree: raw };
    },
    toSql: (params, context) => {
      const tree = params.tree;
      if (tree === null || tree === undefined) return Prisma.sql`TRUE`;
      return compileFilterTree(tree, context.fieldKeys);
    },
  }),
];
