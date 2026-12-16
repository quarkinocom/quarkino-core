import { composedDerived } from "../../../modules/composed.js";
import type { DeclaredBroadcastAudience } from "./define.js";

/** The audiences composed here (M81 T81.17), by key. */
const AUDIENCES = composedDerived<
  DeclaredBroadcastAudience,
  ReadonlyMap<string, DeclaredBroadcastAudience>
>("broadcastAudiences", (audiences) => new Map(audiences.map((entry) => [entry.key, entry])));

/** The audience composed here under `key`, or undefined while its unit is off or nobody declared it. */
export function declaredBroadcastAudience(key: string): DeclaredBroadcastAudience | undefined {
  return AUDIENCES().get(key);
}

/** Every audience a broadcast can be sent to here, in the order the units declare them. */
export function declaredBroadcastAudiences(): readonly DeclaredBroadcastAudience[] {
  return [...AUDIENCES().values()];
}
