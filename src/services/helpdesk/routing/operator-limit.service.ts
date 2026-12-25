import type { FastifyBaseLogger } from "fastify";
import { writeOwnChatLimit } from "../../../repositories/helpdesk/operator.repository.js";
import { NotFoundError } from "../../../utils/app-error.js";
import { AuditAction, AuditTargetType, recordAudit } from "../../audit/audit.service.js";
import { operatorScopeIn, type OperatorScope } from "../core/operator-scope.js";
import { requestRouting } from "./triggers.js";

/**
 * An operator's own chat limit (#183, `livechat-technical.md` §2.5,
 * `shared-foundations.md` §9): `HelpdeskAgentProfile.maxConcurrentChats`,
 * which D5's capacity reads first (`capacity.ts`), set by whoever holds
 * `helpdesk:configure` (`helpdesk_settings.edit`), the right over every other
 * concurrency setting (`livechat-product.md` §7.2, §7.4). The operator reads
 * theirs on `GET /admin/helpdesk/me` and cannot set it (`ticketing-technical.md`
 * §5.3: "read-only for capacity").
 */

export interface ChatLimitView {
  userId: string;
  maxConcurrentChats: number | null;
  updatedAt: string;
}

const operatorNotFound = () => new NotFoundError({ messageKey: "helpdesk.operator_not_found" });

/**
 * `PUT /admin/helpdesk/operators/{userId}/chat-limit`: how many chats this
 * operator serves at once in the acting organisation, whatever team the chat
 * comes from; null: routing and a claim take the team's limit, else 3, and a
 * transfer (which reads only an operator's own) counts none.
 *
 * Somebody who cannot work the organisation's helpdesk (no active membership
 * there, or no `helpdesk:work` in it), another organisation's operator
 * included, is 404 `helpdesk.operator_not_found`: a lead of one organisation
 * learns nothing of another's people. A change is audited, before and after;
 * a change asks routing to pass over the operator's teams,
 * since what waits may now be theirs (any change: a pass that finds no room
 * hands out nothing).
 */
export async function setOperatorChatLimit(
  actor: Pick<OperatorScope, "userId" | "orgId">,
  userId: string,
  maxConcurrentChats: number | null,
  logger?: FastifyBaseLogger,
): Promise<{ chatLimit: ChatLimitView }> {
  const target = await operatorScopeIn(userId, actor.orgId);
  if (!target?.work) throw operatorNotFound();
  const { before, after, updatedAt } = await writeOwnChatLimit(
    actor.orgId,
    userId,
    maxConcurrentChats,
  );
  if (before !== after) {
    await recordAudit(
      {
        actorId: actor.userId,
        action: AuditAction.HelpdeskOperatorChatLimitUpdated,
        targetType: AuditTargetType.User,
        targetId: userId,
        organizationId: actor.orgId,
        metadata: { maxConcurrentChats: { from: before, to: after } },
      },
      logger,
    );
    // There may be room now: routing passes over their teams (a manual team's pass does nothing).
    for (const departmentId of target.departmentIds) {
      await requestRouting({ organizationId: actor.orgId, departmentId });
    }
  }
  return {
    chatLimit: { userId, maxConcurrentChats: after, updatedAt: updatedAt.toISOString() },
  };
}
