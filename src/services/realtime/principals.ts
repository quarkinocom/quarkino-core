import { composedDerived } from "../../modules/composed.js";
import { assertLifecycle, type PointLifecycle } from "../../modules/extension-point.js";

/**
 * Somebody who connects and is not a user (D-011 §6, K3): the helpdesk
 * widget's visitor is the first.
 *
 * A unit declares a **principal type** through the `realtimePrincipals` slot,
 * and mints a ticket for one of them from its own route
 * (`issuePrincipalTicket`). The layer knows a principal by its type and its
 * id, and asks the type, never a table, whether it still stands: the kernel
 * imports no module's model.
 *
 * What a principal may read is what its ticket names, and of that only what
 * each kind lets it read. An `owner` or a `capability` audience refuses it,
 * since neither has a person to compare; a `public` kind admits it; an
 * `authorize` audience sees `subject.principal` and decides.
 */

/** A principal, as a subject carries it. */
export interface StreamPrincipal {
  readonly type: string;
  readonly id: string;
}

export interface RealtimePrincipalType extends PointLifecycle {
  /** `<unit>.<subject>`, as `helpdesk.visitor`: the unit owns it. */
  readonly type: string;
  /** What a principal of this type is, in words. */
  readonly description: string;
  /**
   * Whether the principal may still be connected: asked when its ticket is
   * spent and at every recheck of an open connection. False, or a throw, ends
   * it there.
   */
  stillStands(id: string): Promise<boolean>;
  /** How many connections one principal holds at once, over both transports. Default 3. */
  readonly maxConnections?: number;
}

export const DEFAULT_PRINCIPAL_CONNECTIONS = 3;
export const PRINCIPAL_CONNECTIONS = Object.freeze({ min: 1, max: 20 });

const TYPE = /^[a-z][a-z0-9_]*\.[a-z][a-zA-Z0-9]*$/;
/** A principal's id: what a module's own key looks like (a cuid, a uuid), never free text. */
export const PRINCIPAL_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The unit a principal type's key names as its owner. */
export const principalTypeUnit = (type: string): string => type.slice(0, type.indexOf("."));

export function assertPrincipalType(entry: RealtimePrincipalType): void {
  const name = `Realtime principal type "${String(entry?.type)}"`;
  if (typeof entry?.type !== "string" || !TYPE.test(entry.type) || entry.type.length > 80) {
    throw new Error(`${name}: its type must be <unit>.<subject>, as helpdesk.visitor.`);
  }
  if (typeof entry.description !== "string" || entry.description.trim() === "") {
    throw new Error(`${name}: it must say, in words, who a principal of it is.`);
  }
  if (typeof entry.stillStands !== "function") {
    throw new Error(`${name}: \`stillStands(id)\` answers whether a principal may stay connected.`);
  }
  const max = entry.maxConnections;
  if (
    max !== undefined &&
    (!Number.isInteger(max) || max < PRINCIPAL_CONNECTIONS.min || max > PRINCIPAL_CONNECTIONS.max)
  ) {
    throw new Error(
      `${name}: \`maxConnections\` is a whole number from ${PRINCIPAL_CONNECTIONS.min} to ` +
        `${PRINCIPAL_CONNECTIONS.max}.`,
    );
  }
  assertLifecycle(name, entry);
}

export function definePrincipalType(entry: RealtimePrincipalType): RealtimePrincipalType {
  assertPrincipalType(entry);
  return Object.freeze(entry);
}

const TYPES = composedDerived<RealtimePrincipalType, ReadonlyMap<string, RealtimePrincipalType>>(
  "realtimePrincipals",
  (entries) => new Map(entries.map((entry) => [entry.type, entry])),
);

/** The principal type composed here, or undefined while its unit is off or nobody declared it. */
export function declaredPrincipalType(type: string): RealtimePrincipalType | undefined {
  return TYPES().get(type);
}

/** The key a principal's connections are counted under: never one a user id can take. */
export const principalHolder = (principal: StreamPrincipal): string =>
  `p:${principal.type}:${principal.id}`;

/** The most connections a principal of this type holds at once. */
export const principalCeiling = (type: RealtimePrincipalType): number =>
  type.maxConnections ?? DEFAULT_PRINCIPAL_CONNECTIONS;

/** Whether a principal still stands: its type is composed here and says so. A throw is no. */
export async function principalStillStands(principal: StreamPrincipal): Promise<boolean> {
  const type = declaredPrincipalType(principal.type);
  if (!type) return false;
  try {
    return (await type.stillStands(principal.id)) === true;
  } catch {
    return false;
  }
}
