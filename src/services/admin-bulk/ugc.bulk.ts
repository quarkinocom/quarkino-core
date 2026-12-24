import {} from "../audit/audit.service.js";
import { checkModerateUgc, moderateUgc } from "../ugc/ugc-admin.service.js";
import { defineBulkAction, NOTE_PARAM } from "./define.js";
import type { BulkActionDefinition } from "./types.js";
import type { UgcStatus } from "../../generated/prisma/enums.js";

/**
 * UGC bulk moderation. `approve|reject|spam` each apply the shared `moderateUgc`
 * transition per selected post, with per-record partial success. The per-author
 * email is SUPPRESSED (D1 posture) — a batch emits one ops summary via the bulk
 * engine, not N author emails.
 */
function moderationAction(action: string, status: UgcStatus): BulkActionDefinition {
  return defineBulkAction({
    resource: "ugc",
    action,
    label: `${action[0]!.toUpperCase()}${action.slice(1)} UGC`,
    capability: "ugc:manage",
    params: [NOTE_PARAM],
    check: async (id, _params, ctx) => {
      await checkModerateUgc(
        { id: ctx.actorId, reach: { organizationId: ctx.organizationId, orgScope: "own_org" } },
        id,
        status,
      );
    },
    run: async (id, params, ctx) => {
      await moderateUgc(
        // The bulk pre-flight already refused a selection this actor may not
        // see; narrowing again here is the belt the caller-supplied ids need,
        // because the ids come from the request rather than from a scoped list.
        {
          id: ctx.actorId,
          reach: { organizationId: ctx.organizationId, orgScope: "own_org" },
        },
        id,
        { status, ...(typeof params.note === "string" ? { note: params.note } : {}) },
        { notifyAuthor: false },
      );
    },
  });
}

export const ugcBulkActions: BulkActionDefinition[] = [
  moderationAction("approve", "APPROVED"),
  moderationAction("reject", "REJECTED"),
  moderationAction("spam", "SPAM"),
];
