import type { Prisma } from "../../generated/prisma/client.js";
import { ConflictError } from "../../utils/app-error.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import { assertSpeaksForTheInstance, type OrgReach } from "../authz/org-reach.js";
import { sweepRetention } from "./purge-sweep.js";
import type { PurgeRunResult } from "./registry.js";

export interface PurgeNowResult {
  startedAt: string;
  finishedAt: string;
  totalDeleted: number;
  rows: PurgeRunResult[];
}

/**
 * An operator's "purge now" (#134): every registered purge, the way the
 * schedule runs them, then one audit row for the act.
 *
 * Each job already writes its own `retention.purge` row; this one says WHO
 * asked and what the whole run took. Refused 409 while a purge is running.
 */
export async function purgeRetentionNow(input: {
  actorId: string;
  reach: OrgReach;
}): Promise<PurgeNowResult> {
  // The purge windows are the instance's, and so are the tables: a company's
  // operator holding `settings:manage` in their own organisation may not run it.
  assertSpeaksForTheInstance(input.reach, "retention.purge_is_the_instances");
  const startedAt = new Date();
  const audit = (metadata: Prisma.InputJsonObject) =>
    recordAudit({
      actorId: input.actorId,
      action: AuditAction.RetentionPurgeNow,
      targetType: AuditTargetType.Retention,
      targetId: "all",
      metadata,
    });
  // A run that fails part way has deleted what came before: who asked is said all the
  // same, and each job that finished has its own `retention.purge` row.
  const rows = await sweepRetention().catch(async (error: unknown) => {
    await audit({ failed: true, startedAt: startedAt.toISOString() });
    throw error;
  });
  if (!rows) throw new ConflictError({ messageKey: "retention.purge_running" });
  const totalDeleted = rows.reduce((sum, row) => sum + row.deleted, 0);
  await audit({ totalDeleted, jobs: rows.map((row) => ({ key: row.key, deleted: row.deleted })) });
  return {
    startedAt: startedAt.toISOString(),
    finishedAt: new Date().toISOString(),
    totalDeleted,
    rows,
  };
}
