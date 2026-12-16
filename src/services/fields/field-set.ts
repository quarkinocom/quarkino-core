import { ValidationError } from "../../utils/app-error.js";
import { surfaceAccepts } from "./registry.js";
import { toRegistryKey } from "./legacy.js";
import { parseFieldCondition } from "./visibility.js";
import type { FieldCondition, FieldSurface } from "./types.js";

/**
 * A named, reusable SHAPE — "define address once" (M58 T58.4, #193).
 *
 * An address, a contact, a photographer credit. Each is a composition used by
 * content, spec sheets and (M60 T60.10) attachment metadata, and today each
 * surface re-declares it, so the four copies drift.
 *
 * ## Applied, not resolved — and why that is the design
 *
 * A set's members are written INTO the owning definition's `config` when the
 * set is named, and re-written into every definition that names it when the set
 * changes. The alternative — expanding on every read — is what "resolve" would
 * mean, and it fails on a fact about this codebase: a content field definition
 * is read by thirty-eight call sites (validation, duplication, translation,
 * export, the metadata contract, the attachment mirror), most of them
 * synchronous. A shape only some of them could expand would be a second
 * definition of the same field, which is exactly what this task exists to end.
 *
 * Applying makes every existing consumer correct without touching it, and moves
 * the whole question to the one moment somebody edits a set — where AC 3's and
 * AC 4's evolution rules can be enforced with an operator present to read the
 * refusal, rather than discovered by a reader six months later.
 *
 * ## The evolution rules, which are the hard half
 *
 * A field set is a schema, and every schema eventually changes.
 *
 *   - **gains a member** → applied everywhere; every stored value stays valid
 *     and the new member is absent-and-optional. Nothing to decide.
 *   - **loses a member** → applied, and it goes through the SAME refusal a
 *     hand-edited item field already does (`content.item_field_has_values`):
 *     refused when values exist, forced explicitly, and audited. Stored values
 *     are RETAINED in the record's JSON and become unreachable rather than
 *     deleted — a member removed by mistake must not take the data with it.
 *   - 🔴 **retypes a member** → REFUSED outright, with no force path. A stored
 *     `"12"` reinterpreted from text to number is a silent reinterpretation of
 *     bytes, which AC 4 forbids, and there is no version of "force" that makes
 *     it safe. The operator's route is to remove the member and add a new one
 *     under a different key: two visible acts, both reversible.
 */

/** One member of a set. The same shape a stored item field already has. */
export interface FieldSetMember {
  key: string;
  label: string;
  /** A registry key — `text`, `date`, `select`. Never a legacy enum value. */
  type: string;
  required?: boolean;
  config?: Record<string, unknown> | null;
  /**
   * A member may carry a condition (T58.4 AC 8, over T58.2).
   *
   * Evaluated per ITEM, against the other answers in the same row, which is the
   * only thing "a sibling" can mean inside a repeatable set. It composes with
   * the owner's as an AND by construction: a member of a hidden group is never
   * reached, so most restrictive wins without a rule having to say so.
   *
   * ## 🔒 There is deliberately no member-level PERMISSION
   *
   * A member inherits the owner field's, and that is a decision rather than an
   * omission. T58.3 enforces read permission in exactly ONE place — the
   * serialiser's `redactUnreadable`, which removes a key from the record — and
   * a member lives inside an array of items nested in one of those keys. A
   * member permission would therefore need a second read gate that walked into
   * items, which is precisely what T58.3 AC 6 forbids and what its structural
   * test refuses. A permission the write path honoured and the read path did
   * not would be worse than none: it would read as protection.
   *
   * Whoever needs one member of a set withheld needs the member out of the set,
   * as a field of its own with its own permission.
   */
  visibleWhen?: FieldCondition | null;
}

/** A stored `members` column is JSON. This is the only place that decides what is one. */
export function parseFieldSetMembers(raw: unknown): FieldSetMember[] {
  if (!Array.isArray(raw)) return [];
  const out: FieldSetMember[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const member = item as Record<string, unknown>;
    if (typeof member.key !== "string" || member.key === "") continue;
    if (typeof member.type !== "string" || member.type === "") continue;
    out.push({
      key: member.key,
      label: typeof member.label === "string" ? member.label : member.key,
      type: member.type,
      required: Boolean(member.required),
      config:
        member.config && typeof member.config === "object" && !Array.isArray(member.config)
          ? (member.config as Record<string, unknown>)
          : null,
      visibleWhen: parseFieldCondition(member.visibleWhen),
    });
  }
  return out;
}

const KEY_PATTERN = /^[a-z][a-z0-9_]*$/;

/**
 * A set's own shape is valid, whatever surface it ends up on (T58.4 AC 5).
 *
 * Duplicate member keys are refused here rather than at application time,
 * because a set with two `city` members is broken wherever it is used — and
 * because the member keys are the addresses of stored values, so a duplicate
 * would make one of them permanently unreadable.
 */
export function assertMembersWellFormed(members: readonly FieldSetMember[]): void {
  const seen = new Map<string, number>();
  members.forEach((member, index) => {
    if (!KEY_PATTERN.test(member.key)) {
      throw new ValidationError(
        { members: "field_set.member_key_invalid" },
        { messageKey: "field_set.member_key_invalid", params: { key: member.key } },
      );
    }
    const first = seen.get(member.key);
    if (first !== undefined) {
      // Both positions named: "duplicate key" without them makes an operator
      // scan a twenty-member set to find the pair.
      throw new ValidationError(
        { members: "field_set.member_key_duplicate" },
        {
          messageKey: "field_set.member_key_duplicate",
          params: { key: member.key, first: first + 1, second: index + 1 },
        },
      );
    }
    seen.set(member.key, index);
  });
}

/**
 * This set may be used on this surface (T58.4 AC 2).
 *
 * A set carrying an `image` member is a perfectly good content shape and is not
 * a spec-sheet shape: `SURFACE_TYPES` says a spec takes six simple types and
 * `group`, and nothing richer. The refusal names the MEMBER and the TYPE,
 * because "this set is not allowed here" leaves an operator to work out which
 * of eight members is the problem.
 */
export function assertSetUsableOnSurface(
  setKey: string,
  members: readonly FieldSetMember[],
  surface: FieldSurface,
): void {
  for (const member of members) {
    // Through `toRegistryKey`, because a member's `type` is written in the
    // vocabulary the owning surfaces already store — `TEXT`, `SELECT` — and
    // `IMAGE` means two different types depending on the surface
    // (`docs/field-registry.md` D14). Resolving per surface is what makes one
    // set answerable on both.
    if (surfaceAccepts(surface, toRegistryKey(member.type, surface))) continue;
    throw new ValidationError(
      { fieldSetKey: "field_set.member_not_on_surface" },
      {
        messageKey: "field_set.member_not_on_surface",
        params: { set: setKey, member: member.key, type: member.type, surface },
      },
    );
  }
}

/** What one edit of a set does to the definitions that named it. */
export interface FieldSetChange {
  added: string[];
  removed: string[];
  /** `key → old type → new type`. Refused outright; see the file header. */
  retyped: { key: string; from: string; to: string }[];
}

export function diffFieldSetMembers(
  before: readonly FieldSetMember[],
  after: readonly FieldSetMember[],
): FieldSetChange {
  const byKeyBefore = new Map(before.map((member) => [member.key, member]));
  const byKeyAfter = new Map(after.map((member) => [member.key, member]));
  const change: FieldSetChange = { added: [], removed: [], retyped: [] };

  for (const member of after) {
    const previous = byKeyBefore.get(member.key);
    if (!previous) {
      change.added.push(member.key);
      continue;
    }
    if (previous.type !== member.type) {
      change.retyped.push({ key: member.key, from: previous.type, to: member.type });
    }
  }
  for (const member of before) {
    if (!byKeyAfter.has(member.key)) change.removed.push(member.key);
  }
  return change;
}

/**
 * 🔴 AC 4 — a member's TYPE may not change under stored values.
 *
 * Separate from the removal rule and deliberately harsher: a removal can be
 * forced because the values survive unreachable, and a retype cannot, because
 * the values stay reachable and mean something else. `"12"` read as text and
 * `"12"` read as a number are the same bytes and a different fact, and nothing
 * downstream would report the change.
 */
export function assertNoRetypedMembers(setKey: string, change: FieldSetChange): void {
  const [first] = change.retyped;
  if (!first) return;
  throw new ValidationError(
    { members: "field_set.member_retyped" },
    {
      messageKey: "field_set.member_retyped",
      params: { set: setKey, member: first.key, from: first.from, to: first.to },
    },
  );
}

/**
 * The members as an owning definition's item-field array.
 *
 * The shape `itemFieldSpecs` already reads, so an applied set is
 * indistinguishable from a hand-written one to every consumer — which is the
 * whole point of applying rather than resolving.
 */
export function membersAsItemFields(members: readonly FieldSetMember[]): Record<string, unknown>[] {
  return members.map((member) => ({
    key: member.key,
    label: member.label,
    type: member.type,
    required: member.required ?? false,
    ...(member.config ? { config: member.config } : {}),
    // T58.4 AC 8 — a member's own condition travels with it and composes with
    // the owner's as an AND by construction: the owner's decides whether the
    // group is shown at all, and the member's decides whether it applies inside
    // a row that was shown. Most restrictive wins because a member of a hidden
    // group is never reached. There is no member-level PERMISSION — see
    // {@link FieldSetMember.visibleWhen} for why that is a decision.
    ...(member.visibleWhen ? { visibleWhen: member.visibleWhen } : {}),
  }));
}
