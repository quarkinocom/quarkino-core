/**
 * A scope a service client can be given (M81 T81.13, D81.11).
 *
 * A client reaches a `service` route by holding the scope the route requires
 * (`fastify.requireScope`). The scopes are not the operators' capabilities and
 * are never derived from them: what a partner's back end may do is a list a
 * module wrote for it on purpose, through the `clientScopes` slot. A client is
 * given scopes from the composed list only, and a route that requires one no
 * composed unit declares stops the app.
 */
export interface ClientScope {
  /** `<unit>:<verb>`, as `metered_lookup:read`. The unit is the one that declares it. */
  readonly key: string;
  /** The name an operator picks it by, in English; a panel may localise it. */
  readonly label: string;
  /** What a client holding it may do, in a sentence an operator decides by. */
  readonly description: string;
}

const KEY = /^[a-z][a-z0-9_]*:[a-z][a-z0-9_]*$/;

/** The unit a scope is keyed for: the part before the colon. */
export const clientScopeUnit = (key: string): string => key.slice(0, key.indexOf(":"));

export function assertClientScope(scope: ClientScope): void {
  const name = `Client scope "${String(scope?.key)}"`;
  if (typeof scope?.key !== "string" || !KEY.test(scope.key) || scope.key.length > 80) {
    throw new Error(
      `${name}: a scope is keyed \`<unit>:<verb>\` in lower case, digits and underscores, ` +
        "as metered_lookup:read.",
    );
  }
  if (typeof scope.label !== "string" || scope.label.trim() === "") {
    throw new Error(`${name}: it must have a label, the name an operator picks it by.`);
  }
  if (typeof scope.description !== "string" || scope.description.trim() === "") {
    throw new Error(
      `${name}: it must have a description. An operator gives a scope to an outside ` +
        "service by reading what it lets that service do.",
    );
  }
}

/**
 * Declare a scope. Which unit the key names, and that no other declares it,
 * is checked where the units are composed.
 */
export function defineClientScope(scope: ClientScope): ClientScope {
  assertClientScope(scope);
  return Object.freeze({ key: scope.key, label: scope.label, description: scope.description });
}
