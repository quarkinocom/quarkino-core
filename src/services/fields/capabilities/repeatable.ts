import { accept, configOf, reject } from "../types/helpers.js";
import type { FieldContext, FieldSpec, FieldValueResult } from "../types.js";
import { toRegistryKey } from "../legacy.js";
import { parseFieldCondition } from "../visibility.js";
import { isEmptyInput as isEmptyValue, resolveHiddenFields } from "../validate.js";

/**
 * A repeatable list of typed sub-fields (M35 T35.2a).
 *
 * `GROUP` already solved this properly — a list of items, each validated
 * against declared sub-fields, capped so a group cannot nest forever, with every
 * failing child reported under its own path so an operator fixes a whole form in
 * one pass rather than one save at a time. What it did NOT do is let anything
 * else use it: `ALBUM` and `GALLERY` predate it and each carries a fixed item
 * shape nobody can add to, which the Quark study records as one of that
 * product's most-requested changes.
 *
 * So the mechanics move here, unchanged, and `group` becomes their first caller.
 * Nothing in this file knows what a group, an album or a gallery is.
 *
 * ## Stable item keys
 *
 * A plain array identifies its items by POSITION, so reordering two items and
 * editing one is indistinguishable from deleting both and creating two others.
 * That is fine while items are only ever rendered, and wrong the moment anything
 * points AT one — a translation, a per-item asset, a diff in a review screen.
 *
 * A keyed field-set therefore carries `_key` on every item. The key is the
 * CALLER'S, not this module's: `validate` is pure, and a function that minted an
 * id would return a different answer for the same input, which is the property
 * that makes the whole engine unit-testable. What the engine does is insist on
 * one, refuse a repeat, and preserve it.
 *
 * `group` does not declare it. Its stored items have no `_key` today and adding
 * one would rewrite live content to answer a question nobody has asked of it.
 */

/** A field-set, and one field-set inside it. */
export const MAX_ITEM_DEPTH = 2;

/** Where an item's identity lives, when the field-set is keyed. */
export const ITEM_KEY = "_key";

const MAX_ITEM_KEY_LENGTH = 64;

export interface RepeatableOptions {
  /** Items carry a stable `_key` that the caller supplies and this preserves. */
  keyed?: boolean;
  /** How deeply a field-set may nest inside another. */
  maxDepth?: number;
  /** The config key holding the item's sub-field definitions. */
  fieldsKey?: string;
  /** The item shape to use when the definition declares none. */
  fieldDefaults?: readonly unknown[];
  /** Applied to every item field — how strictly it reads, and what an unanswered one writes. */
  itemFieldOverrides?: Pick<FieldSpec, "strictness" | "onEmpty">;
  /** What the item IS, when it is about something. See {@link ItemBase}. */
  itemBase?: ItemBase;
  /** A cap on how many items one field-set may hold. */
  maxItems?: number;
  tooMany?: string;
  /** Message keys, so a caller keeps the wording its surface already used. */
  notAList?: string;
  tooDeep?: string;
  invalidItems?: string;
}

export type ChildFailure = { messageKey: string; params?: Record<string, string | number> };

/**
 * An item's own value, before its declared fields are read.
 *
 * Some field-sets are ABOUT something. An album item is a reference to an asset
 * with fields hung off it, and the reference is not one of those fields — it is
 * what the item IS. A caller contributes it here rather than declaring a
 * sub-field for it, because a sub-field would nest the id one level deeper and
 * rewrite every stored album.
 *
 * Returning a failure marks the whole ITEM bad and skips its fields: there is
 * nothing to say about the caption of a photograph that does not exist.
 */
export type ItemBase = (
  /**
   * The RAW array element, not an object-coerced view of it.
   *
   * An album item may be a bare asset id string, and a base that only ever saw
   * `{}` would reject every one of them. The parity harness caught exactly that
   * on the first attempt, which is what it is for.
   */
  item: unknown,
  context: FieldContext,
) => { ok: true; value: Record<string, unknown> } | ChildFailure;

/**
 * The item's sub-fields, read defensively.
 *
 * A sub-field spec is stored JSON, so nothing here may assume it was written by
 * the code that reads it — a definition edited by hand, or written before a
 * column existed, must degrade rather than throw.
 */
export function itemFieldSpecs(
  spec: FieldSpec,
  fieldsKey = "subFields",
  defaults?: readonly unknown[],
  overrides?: Pick<FieldSpec, "strictness" | "onEmpty">,
): FieldSpec[] {
  const declared = configOf(spec)[fieldsKey];
  // A field-set that declares nothing falls back to whatever its type says its
  // items have always carried. That is what lets a shape move out of code into
  // a declaration with no migration: the default IS the old behaviour.
  const raw = Array.isArray(declared) ? declared : defaults;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((f): f is Record<string, unknown> => Boolean(f) && typeof f === "object")
    .map((f) => {
      const key = typeof f.key === "string" ? f.key : "";
      const label = typeof f.label === "string" ? f.label : key;
      // Through `toRegistryKey`, and idempotently: a stored member's type is
      // written in whatever vocabulary its surface uses — content stores
      // `TEXT`, and the media types declare `text` in code — so the engine has
      // to be handed one. The content adapter already converted its own before
      // this ran, and the map is identity on a key that is already registry, so
      // the only thing this changes is the surface that did NOT convert: a
      // spec GROUP resolved every member to "no field type called TEXT", which
      // made M35's one deliberate widening unusable.
      const type = typeof f.type === "string" ? toRegistryKey(f.type) : "";
      const config =
        f.config && typeof f.config === "object" && !Array.isArray(f.config)
          ? (f.config as Record<string, unknown>)
          : null;
      return {
        key,
        label,
        type,
        required: Boolean(f.required),
        config,
        // A member may be shown only while a SIBLING MEMBER of the same item
        // agrees (M58 T58.4 AC 8, over T58.2). Read here so the condition
        // survives into the spec the engine validates; evaluated per ITEM
        // below, because "the other answer in this row" is what a member's
        // condition can possibly mean.
        visibleWhen: parseFieldCondition(f.visibleWhen),
        // A field-set's children read the way the FIELD-SET does unless its
        // type says otherwise: a spec sheet reads strictly (D1), and a spec row
        // that suddenly coerced inside its items would be one rule with two
        // answers depending on nesting.
        strictness: spec.strictness,
        ...(overrides ?? {}),
      };
    });
}

/**
 * How deep a field-set's declarations go — the WRITE-time check.
 *
 * Enforced when the definition is saved, not when a value arrives: by value
 * time the definition is already stored and the author has gone, so a check
 * there refuses somebody's content because of somebody else's mistake.
 */
export function itemDepthExceeded(
  subFields: readonly unknown[] | undefined,
  depth = 1,
  maxDepth = MAX_ITEM_DEPTH,
  fieldsKey = "subFields",
): boolean {
  if (!subFields || subFields.length === 0) return false;
  if (depth > maxDepth) return true;
  return subFields.some((field) => {
    if (!field || typeof field !== "object") return false;
    const config = (field as { config?: Record<string, unknown> | null }).config;
    const nested = config?.[fieldsKey];
    return Array.isArray(nested) && itemDepthExceeded(nested, depth + 1, maxDepth, fieldsKey);
  });
}

/**
 * The item field KEYS a definition declares, in order (M35 T35.2b).
 *
 * For readers that need the shape without validating a value — a public view
 * deciding which keys to emit, in the order they were declared. Order is what
 * keeps a payload byte-identical when a shape moves out of code into a
 * declaration.
 */
export function itemFieldKeysFrom(
  config: Record<string, unknown> | null | undefined,
  fieldsKey = "subFields",
  defaults?: readonly unknown[],
): string[] {
  const declared = config?.[fieldsKey];
  const raw = Array.isArray(declared) ? declared : defaults;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((f): f is Record<string, unknown> => Boolean(f) && typeof f === "object")
    .map((f) => (typeof f.key === "string" ? f.key : ""))
    .filter((key) => key !== "");
}

/**
 * Every item field a definition declares, at every level (F-174).
 *
 * `itemFieldKeysFrom` answers for the first level only, and a member may itself
 * be a group with members of its own (up to {@link MAX_ITEM_DEPTH}). A guard
 * that compares first levels cannot see a nested member leave. Each path names
 * the keys from the outermost item down: `["address", "street"]` is the
 * `street` of every `address` item inside each item of the field.
 */
export function itemFieldPathsFrom(
  config: Record<string, unknown> | null | undefined,
  fieldsKeys: readonly string[] = ["subFields", "itemFields"],
  prefix: readonly string[] = [],
  depth = 1,
): string[][] {
  const paths: string[][] = [];
  if (depth > MAX_ITEM_DEPTH + 1) return paths;
  for (const fieldsKey of fieldsKeys) {
    const declared = config?.[fieldsKey];
    if (!Array.isArray(declared)) continue;
    for (const member of declared) {
      if (!member || typeof member !== "object") continue;
      const key = (member as { key?: unknown }).key;
      if (typeof key !== "string" || key === "") continue;
      const path = [...prefix, key];
      paths.push(path);
      const nested = (member as { config?: unknown }).config;
      if (nested && typeof nested === "object" && !Array.isArray(nested)) {
        paths.push(
          ...itemFieldPathsFrom(nested as Record<string, unknown>, fieldsKeys, path, depth + 1),
        );
      }
    }
  }
  return paths;
}

/**
 * The declared paths that `after` no longer has, outermost only (F-174).
 *
 * A member removed together with its own members is one removal: the count of
 * the parent already covers what is stored below it, and listing the children
 * as well would count one value twice.
 */
export function removedItemFieldPaths(
  before: Record<string, unknown> | null | undefined,
  after: Record<string, unknown> | null | undefined,
): string[][] {
  const remaining = new Set(itemFieldPathsFrom(after).map((p) => JSON.stringify(p)));
  const gone = itemFieldPathsFrom(before).filter((p) => !remaining.has(JSON.stringify(p)));
  const goneSet = new Set(gone.map((p) => JSON.stringify(p)));
  return gone.filter((p) => {
    for (let n = 1; n < p.length; n += 1) {
      if (goneSet.has(JSON.stringify(p.slice(0, n)))) return false;
    }
    return true;
  });
}

/**
 * A jsonpath that selects, inside a stored value, the item member at `path`.
 * Every step goes through each array it meets (`[*]`), and keys are quoted so a
 * key can never be read as syntax. `root` is `$` for a value that is the list
 * itself and `$."field"` for an entry's `data`.
 */
export function itemMemberJsonPath(root: string, path: readonly string[]): string {
  return path.map((key) => `[*].${JSON.stringify(key)}`).reduce((acc, step) => acc + step, root);
}

function keyOf(item: Record<string, unknown>): string | null {
  const value = item[ITEM_KEY];
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_ITEM_KEY_LENGTH) return null;
  return trimmed;
}

/**
 * Validate a repeatable field-set. The whole of the capability.
 *
 * Every failing sub-field is reported under its own path — `[1].question`, and
 * `[0].mid[0].deep` for a nested one — because reporting only the first would
 * make a twenty-item form fixable one save at a time.
 */
export function validateRepeatable(
  spec: FieldSpec,
  raw: unknown,
  context: FieldContext,
  options: RepeatableOptions = {},
): FieldValueResult {
  const notAList = options.notAList ?? "field.item_set.not_a_list";
  if (!Array.isArray(raw)) return reject(notAList);

  const depth = context.depth ?? 0;
  if (depth + 1 > (options.maxDepth ?? MAX_ITEM_DEPTH)) {
    return reject(options.tooDeep ?? "field.item_set.too_deep");
  }

  if (options.maxItems !== undefined && raw.length > options.maxItems) {
    return reject(options.tooMany ?? "field.item_set.too_many", { max: options.maxItems });
  }

  const validateChild = context.validateChild;
  // Only the engine supplies this, and only the engine calls a type. Reaching
  // here without it means the type was invoked directly, which is a programming
  // error rather than a bad value — refused rather than silently accepting.
  if (!validateChild) return reject(notAList);

  const subs = itemFieldSpecs(
    spec,
    options.fieldsKey,
    options.fieldDefaults,
    options.itemFieldOverrides,
  );
  const items: Record<string, unknown>[] = [];
  const children: Record<string, ChildFailure> = {};
  const seenKeys = new Set<string>();

  raw.forEach((item, index) => {
    const source = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
    const out: Record<string, unknown> = {};

    if (options.itemBase) {
      const base = options.itemBase(item, context);
      if (!("ok" in base)) {
        children[`[${index}]`] = base;
        return;
      }
      Object.assign(out, base.value);
    }

    if (options.keyed) {
      const key = keyOf(source);
      if (!key) {
        children[`[${index}]`] = { messageKey: "field.item_set.key_required" };
        return;
      }
      if (seenKeys.has(key)) {
        children[`[${index}]`] = { messageKey: "field.item_set.key_duplicate", params: { key } };
        return;
      }
      seenKeys.add(key);
      // Written first so it survives whatever the sub-fields do, and so the
      // stored order of an item's own keys is stable between saves.
      out[ITEM_KEY] = key;
    }

    // 🔴 T58.4 AC 8 — per ITEM, and the composition is an AND by construction:
    // the OWNER's condition decides whether this field is reached at all (the
    // engine refused it before `validate` ran), and a member's decides whether
    // it applies inside a row that was reached. Most restrictive wins, because
    // a member of a hidden group is never evaluated at all.
    //
    // Applied HERE rather than handed down on the context, deliberately: a
    // hidden set on the child's `FieldContext` would be a sibling fact reaching
    // a type's `validate`, which is exit criterion 3 and is asserted against in
    // `test/unit/field-visibility.test.ts`. The decision is the engine's; the
    // type never learns it was made.
    const hidden = resolveHiddenFields(subs, source, context);

    for (const sub of subs) {
      if (hidden.has(sub.key)) {
        // The same rule the top level applies: a hidden member has no value, so
        // its `required` does not apply and a submitted one is refused rather
        // than stored under a question this row says was not asked.
        if (!isEmptyValue(source[sub.key])) {
          children[`[${index}].${sub.key}`] = {
            messageKey: "field.hidden_not_writable",
            params: { field: sub.visibleWhen?.field ?? sub.key },
          };
        }
        continue;
      }
      const outcome = validateChild(sub, source[sub.key], { ...context, depth: depth + 1 });
      if (!outcome.ok) {
        const path = `[${index}].${sub.key}`;
        // A nested field-set reports its own paths; prefixing them keeps the
        // full route to the failing value instead of stopping at the set that
        // contained it.
        if (outcome.children) {
          for (const [inner, failure] of Object.entries(outcome.children)) {
            children[`${path}${inner}`] = failure;
          }
        } else {
          children[path] = {
            messageKey: outcome.messageKey,
            ...(outcome.params ? { params: outcome.params } : {}),
          };
        }
        continue;
      }
      if (!("omit" in outcome)) out[sub.key] = outcome.value;
    }
    items.push(out);
  });

  if (Object.keys(children).length > 0) {
    return {
      ok: false,
      messageKey: options.invalidItems ?? "field.item_set.invalid_items",
      children,
    };
  }
  return accept(items);
}
