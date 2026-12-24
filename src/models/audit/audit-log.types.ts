import type { ActorRef } from "../../services/actor/actor.js";

export interface AuditLogDTO {
  id: string;
  actorId: string | null;
  /** The resolved actor (#545); null when the entry records no actor. */
  actor: ActorRef | null;
  /** The operator acting as the actor in a support visit; null otherwise. */
  impersonatorId: string | null;
  impersonator: ActorRef | null;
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
