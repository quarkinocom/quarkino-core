/**
 * An audited action a unit declares (M81 T81.19).
 *
 * The audit registry was the kernel's file, so a module that did something
 * worth recording had nowhere to name it: `recordAudit` took the kernel's
 * values and nothing else. A unit now declares its actions through the
 * `auditActions` slot, and `recordAudit` writes an action that is composed
 * where it runs.
 *
 * What #1071 closed stays closed. The kernel's own actions are still the
 * `AuditAction` object and still a TYPE, so one it never declared does not
 * compile. A module's cannot be a type the kernel knows, so its key is a
 * branded string only `defineAuditAction` makes, and the write is refused at
 * run time where no composed unit declares it: said in the log, never thrown
 * into the act it would have recorded.
 */

declare const DECLARED: unique symbol;

/**
 * The key of an action a unit declared. A plain string is not one, which is
 * what keeps a typed-out action a compile error at `recordAudit`.
 */
export type DeclaredAuditActionKey = string & { readonly [DECLARED]: true };

export interface AuditActionDefinition {
  /**
   * A module's: `<unit>.<subject>.<verb>`, as `metered_lookup.lookup.refunded`.
   * The kernel's keep the names they were first written under.
   */
  readonly key: DeclaredAuditActionKey;
  /** What the action is, in English; a panel may localise it. */
  readonly label: string;
}

/** A module's key: three dotted parts, the first its unit. */
const MODULE_KEY = /^[a-z][a-z0-9_]*(?:\.[a-z0-9][a-z0-9_]*){2}$/;

/** The unit a module's action is keyed for: the part before the first dot. */
export const auditActionUnit = (key: string): string => key.slice(0, key.indexOf("."));

/** Whether a key has the shape a module's action is declared in. */
export const isModuleAuditActionKey = (key: string): boolean => MODULE_KEY.test(key);

export function assertAuditAction(action: AuditActionDefinition): void {
  const name = `Audit action "${String(action?.key)}"`;
  if (typeof action?.key !== "string" || action.key.trim() === "" || action.key.length > 120) {
    throw new Error(`${name}: its key is the name the action is recorded and filtered under.`);
  }
  if (typeof action.label !== "string" || action.label.trim() === "") {
    throw new Error(`${name}: it must have a label, what the action is in English.`);
  }
}

/**
 * Declare an action of a module. The key is `<unit>.<subject>.<verb>`; which
 * unit that is, and that no other declares it, is checked where the units are
 * composed.
 */
export function defineAuditAction(action: { key: string; label: string }): AuditActionDefinition {
  if (typeof action?.key !== "string" || !MODULE_KEY.test(action.key)) {
    throw new Error(
      `Audit action "${String(action?.key)}": a module's action is keyed ` +
        "`<unit>.<subject>.<verb>` in lower case, digits and underscores, as " +
        "metered_lookup.lookup.refunded.",
    );
  }
  const defined = { key: action.key as DeclaredAuditActionKey, label: action.label };
  assertAuditAction(defined);
  return Object.freeze(defined);
}
