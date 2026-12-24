import { unknownActor, type ActorRef } from "../../services/actor/actor.js";
import type { AuditLog } from "../../generated/prisma/client.js";
import type { AuditLogDTO } from "./audit-log.types.js";

export function toAuditLogDTO(
  row: AuditLog,
  /**
   * The page's resolved actors (#545). Passed in rather than looked up here so
   * the mapper stays synchronous and the lookup stays ONE query for the page —
   * a mapper that could await is a mapper that becomes an N+1.
   */
  actors?: ReadonlyMap<string, ActorRef>,
): AuditLogDTO {
  const named = (id: string | null) => (id ? (actors?.get(id) ?? unknownActor(id)) : null);
  return {
    id: row.id,
    actorId: row.actorId,
    actor: named(row.actorId),
    impersonatorId: row.impersonatorId,
    impersonator: named(row.impersonatorId),
    action: row.action,
    targetType: row.targetType,
    targetId: row.targetId,
    metadata: row.metadata ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}
