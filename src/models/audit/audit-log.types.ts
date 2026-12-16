import type { ActorRef } from "../../services/actor/actor.js";

export interface AuditLogDTO {
  id: string;
  actorId: string | null;
  /** The resolved actor (#545); null when the entry records no actor. */
  actor: ActorRef | null;
  action: string;
  targetType: string;
  targetId: string | null;
  metadata: unknown;
  createdAt: string;
}

export interface AuditLogListResult {
  logs: AuditLogDTO[];
  total: number;
  page: number;
  pageSize: number;
}
