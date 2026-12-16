import { composedDerived } from "../../modules/composed.js";
import type { ClientScope } from "./define.js";

/** The scopes composed here (M81 T81.13), by key. */
const SCOPES = composedDerived<ClientScope, ReadonlyMap<string, ClientScope>>(
  "clientScopes",
  (scopes) => new Map(scopes.map((scope) => [scope.key, scope])),
);

/** The scope composed here under `key`, or undefined while its unit is off or nobody declared it. */
export function declaredClientScope(key: string): ClientScope | undefined {
  return SCOPES().get(key);
}

/** Every scope a client can be given here, in the order the units declare them. */
export function declaredClientScopes(): readonly ClientScope[] {
  return [...SCOPES().values()];
}
