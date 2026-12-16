import { CAPABILITIES, type Capability } from "../authz/capabilities.js";
import { isDeclaredPermission, permissionGranted } from "../authz/catalog.js";
import { permissionsForCapabilities } from "../authz/permission-resolver.js";
import { ValidationError } from "../../utils/app-error.js";

/**
 * Who may read and who may write one FIELD (M58 T58.3, #192).
 *
 * Permission has been per RESOURCE since M9 — `requirePermission` on a route —
 * and per PANEL in the sale-rules registry. Nothing has been per field, and
 * M35 made that cheap: the metadata already knows every field, so the only
 * thing missing was a place to say it and two places to enforce it.
 *
 * ## The two directions, and why exactly one place each
 *
 * READ is enforced by {@link redactUnreadable}, called from the serialiser.
 * WRITE is enforced by the engine, which already refuses a hidden field and
 * refuses an unwritable one beside it. A second copy of either would be a
 * place to forget, and the failure of a forgotten read check is a disclosure
 * nobody notices — `test/unit/field-permission.test.ts` asserts the count
 * structurally for that reason.
 *
 * ## 🔒 What "absent" means
 *
 * A field the actor may not read is removed from the payload entirely, not
 * nulled and not replaced with a marker. A null tells the reader the field
 * exists and is empty; a marker tells them it exists and is withheld. Both are
 * facts about a value they are not entitled to, and both make the field's
 * existence — and often its emptiness — recoverable.
 */

/** One field's declaration, as much of it as this module needs. */
export interface PermissionedField {
  key: string;
  readPermission?: string | null;
  writePermission?: string | null;
  /**
   * A DERIVED field's inputs (M58 T58.5 AC 5, #191).
   *
   * Present so the closure below can be computed here, in the one place both
   * questions are already answered. See {@link unreadableKeys}.
   */
  computed?: { op: string; args: unknown[] } | null;
}

/** What an actor may do, as far as fields are concerned. */
export interface FieldAccess {
  /** Whether the actor holds a permission string from the catalogue. */
  can: (permission: string) => boolean;
}

/**
 * Access that grants everything.
 *
 * 🔒 T58.3 AC 7, and it is a decision rather than a shortcut. Two kinds of
 * caller run with it and both are right:
 *
 *   - an EXPORT BUNDLE and its import. A bundle is a copy of the record, and a
 *     redacted copy re-imported is silent data loss — the exact bug AC 3 exists
 *     to prevent, arriving through a different door.
 *   - a DATA-SUBJECT export. Operator permission is a statement about
 *     operators; it has no opinion about whether a person may have their own
 *     data, and using it as one would let a field permission suppress a legal
 *     obligation.
 *
 * Every other path resolves the actor's real permissions.
 */
export const FULL_FIELD_ACCESS: FieldAccess = { can: () => true };

/** No admin identity at all — the public reader. Fail-closed by construction. */
export const PUBLIC_FIELD_ACCESS: FieldAccess = { can: () => false };

/** The actor's own permissions, as the field layer asks about them. */
export function fieldAccessFor(held: readonly string[]): FieldAccess {
  return { can: (permission) => permissionGranted(held, permission) };
}

/**
 * Keys this actor may not READ.
 *
 * The read permission is the floor for both directions: a field you cannot see
 * is a field you cannot be asked to preserve.
 */
export function unreadableKeys(
  specs: readonly PermissionedField[],
  access: FieldAccess,
): ReadonlySet<string> {
  const out = new Set<string>();
  for (const spec of specs) {
    if (spec.readPermission && !access.can(spec.readPermission)) out.add(spec.key);
  }

  // 🔒 M58 T58.5 AC 5 — the most subtle leak in the milestone, and it is the
  // COMPOSITION of two features that are each correct on their own.
  //
  // An actor who may not read `salary` reads `salary_band`, which is computed
  // from it. They now know the salary to within a band. The same shape covers
  // "is the margin positive", "how many withheld rows are there", and every
  // other derivation: a computed field is an ORACLE for its inputs, and the
  // only sound rule is that it inherits their restriction.
  //
  // So: a computed field is unreadable to anybody who cannot read any one of
  // its inputs, transitively — a computation over a computation carries the
  // whole closure. Most restrictive wins, which is the only direction that can
  // be safe when the two answers disagree.
  let grew = true;
  while (grew) {
    grew = false;
    for (const spec of specs) {
      if (!spec.computed || out.has(spec.key)) continue;
      for (const input of inputsOf(spec.computed)) {
        if (!out.has(input)) continue;
        out.add(spec.key);
        grew = true;
        break;
      }
    }
  }
  return out;
}

/** Every sibling key a computation reads, at any depth. Local, so this module stays a leaf. */
function inputsOf(computed: { args: unknown[] }): string[] {
  const found: string[] = [];
  const walk = (node: { args: unknown[] }): void => {
    for (const arg of node.args) {
      if (!arg || typeof arg !== "object" || Array.isArray(arg)) continue;
      const candidate = arg as { field?: unknown; args?: unknown };
      if (typeof candidate.field === "string") found.push(candidate.field);
      else if (Array.isArray(candidate.args)) walk(candidate as { args: unknown[] });
    }
  };
  walk(computed);
  return found;
}

/** Keys this actor may not WRITE — its own permission, or the read floor. */
export function unwritableKeys(
  specs: readonly PermissionedField[],
  access: FieldAccess,
): ReadonlySet<string> {
  const out = new Set<string>();
  for (const spec of specs) {
    if (spec.readPermission && !access.can(spec.readPermission)) out.add(spec.key);
    else if (spec.writePermission && !access.can(spec.writePermission)) out.add(spec.key);
  }
  return out;
}

/**
 * 🔒 The ONE read-direction enforcement point. Removes, never nulls.
 *
 * Returns the same object when nothing is withheld, so the ordinary case — no
 * field in the whole record declares a permission — costs one comparison.
 */
export function redactUnreadable(
  values: Record<string, unknown>,
  unreadable: ReadonlySet<string>,
): Record<string, unknown> {
  if (unreadable.size === 0) return values;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(values)) {
    if (!unreadable.has(key)) out[key] = value;
  }
  return out;
}

/**
 * Carry forward what the actor was not allowed to touch (T58.3 AC 3).
 *
 * 🔴 The classic field-permission data-loss bug, and the reason this function
 * exists rather than a comment saying "remember to merge". A surface whose
 * write REPLACES the record — content's `data` is one — hands the engine what
 * the client sent, and the client sent what it was given, which had the
 * unreadable fields removed. Without this the first save by a restricted
 * operator erases every field they were never shown, silently, and the record
 * looks perfectly well-formed afterwards.
 */
export function preserveWithheld(
  values: Record<string, unknown>,
  stored: Record<string, unknown> | null | undefined,
  withheld: ReadonlySet<string>,
): Record<string, unknown> {
  if (withheld.size === 0 || !stored) return values;
  const out = { ...values };
  for (const key of withheld) {
    if (key in stored) out[key] = stored[key];
    else delete out[key];
  }
  return out;
}

/**
 * Every capability, expanded once. A permission nothing here covers is a
 * permission no grant can produce.
 */
const REACHABLE: ReadonlyArray<readonly [Capability, string[]]> = CAPABILITIES.map((capability) => [
  capability,
  permissionsForCapabilities([capability]),
]);

function someGrantReaches(permission: string): boolean {
  return REACHABLE.some(([, expanded]) => permissionGranted(expanded, permission));
}

/**
 * 🔒 A field may only name a permission somebody can actually hold
 * (T58.3 AC 5).
 *
 * #691 is what the other answer costs: the `claims` resource was declared and
 * gated on five routes, and no capability expanded to a single one of its
 * permissions — so every request 403'd, including a super-admin's, and every
 * "an unauthorised actor is refused" test passed more easily than it should
 * have. A field naming an unreachable permission is that defect one level
 * down, and worse: the field is not merely unusable, it is INDISTINGUISHABLE
 * from a field that is broken, so the first person to look will change the
 * wrong thing.
 *
 * Checked when the definition is written, which is the only moment the answer
 * is cheap and somebody is present to read it.
 */
export function assertFieldPermissionsGrantable(
  fields: readonly PermissionedField[],
  field = "readPermission",
): void {
  for (const declared of fields) {
    for (const [property, permission] of [
      ["readPermission", declared.readPermission],
      ["writePermission", declared.writePermission],
    ] as const) {
      if (!permission) continue;
      if (!isDeclaredPermission(permission)) {
        throw new ValidationError(
          { [field]: "field.permission_unknown" },
          {
            messageKey: "field.permission_unknown",
            params: { key: declared.key, permission },
          },
        );
      }
      if (!someGrantReaches(permission)) {
        throw new ValidationError(
          { [field]: "field.permission_unreachable" },
          {
            messageKey: "field.permission_unreachable",
            params: { key: declared.key, permission, property },
          },
        );
      }
    }
  }
}
