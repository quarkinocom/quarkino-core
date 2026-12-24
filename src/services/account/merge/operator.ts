import type { FastifyBaseLogger } from "fastify";
import { absorbAccounts, type AbsorbResult } from "./absorb.js";
import { mergeRefused } from "./define.js";

/**
 * An operator's merge of two accounts (M81 T81.12): `POST
 * /admin/users/{id}/absorb`, behind `users:merge` and a fresh step-up.
 *
 * The operator's own account is on neither side. `absorbAccounts` would refuse
 * it as an administrator's anyway; it is refused here first and by its own
 * name, so that the rule does not rest on every operator being one.
 */
export async function absorbAccountForOperator(
  operatorId: string,
  intoUserId: string,
  input: { fromUserId: string; reason: string; dryRun?: boolean },
  logger?: FastifyBaseLogger,
): Promise<AbsorbResult> {
  if (operatorId === intoUserId || operatorId === input.fromUserId) {
    throw mergeRefused("own_account");
  }
  return absorbAccounts({
    fromUserId: input.fromUserId,
    intoUserId,
    actor: { kind: "admin", userId: operatorId },
    reason: input.reason,
    ...(input.dryRun ? { dryRun: true } : {}),
    ...(logger ? { logger } : {}),
  });
}
