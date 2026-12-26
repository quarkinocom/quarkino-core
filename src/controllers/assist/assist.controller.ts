import type { FastifyReply, FastifyRequest } from "fastify";
import { Prisma } from "../../generated/prisma/client.js";
import { scopedQuery } from "../../services/authz/scope.js";
import { viewerForAdmin } from "../../services/authz/visibility.js";
import { adminAccess } from "../../services/authz/admin-access.js";
import { permissionGranted } from "../../services/authz/catalog.js";
import { hasCapability } from "../../services/authz/capabilities.js";
import { ForbiddenError, NotFoundError } from "../../utils/app-error.js";
import {
  acceptSuggestion,
  describeAction,
  discardSuggestion,
  runAssistAction,
} from "../../services/assist/assist.service.js";
import { allAssistActions, getAssistAction } from "../../services/assist/registry.js";

/**
 * The assist surface (M45 T45.3a/T45.3c).
 *
 * Three endpoints, and the shape of the set is the point: LIST what exists, RUN
 * one of them by key, ACCEPT what it said. There is no fourth endpoint that
 * takes prompt text, and `assist-registry.test.ts` enumerates the routes to
 * keep it that way — including against one added "temporarily" during
 * development, which is how a closed set stops being closed.
 */

/** The access narrowing both assist endpoints apply — one place, so they agree. */
function accessFor(request: FastifyRequest) {
  const admin = request.adminUser!;
  const { orgScope } = scopedQuery(
    admin.grants,
    "content.*.edit",
    "authorId",
    Prisma.raw(`"author_id"`),
    admin.id,
    admin.organization.id,
  );
  return {
    admin,
    access: {
      organizationId: admin.organization.id,
      orgScope,
      viewer: viewerForAdmin(admin),
    },
  };
}

/** The actions THIS operator may run — the catalogue, never the prompts. */
export async function getAssistActions(request: FastifyRequest, reply: FastifyReply) {
  const capabilities = request.adminUser!.capabilities;
  const actions = allAssistActions()
    .filter((action) => hasCapability(capabilities, action.capability))
    .map(describeAction);
  return reply.code(200).send({ actions });
}

export async function postAssistRun(
  request: FastifyRequest<{
    Params: { action: string };
    Body: { entryId: string; assetId?: string };
  }>,
  reply: FastifyReply,
) {
  const { admin, access } = accessFor(request);
  const action = getAssistAction(request.params.action);
  // An unknown key is a 404 (AC4). Checked before the capability, because the
  // capability of an action that does not exist is not a question.
  if (!action) throw new NotFoundError({ messageKey: "assist.action_unknown" });
  if (!hasCapability(admin.capabilities, action.capability)) {
    throw new ForbiddenError({ messageKey: "auth.you_do_not_have_permission_to" });
  }
  const suggestion = await runAssistAction(
    action.key,
    request.body.entryId,
    admin.id,
    access,
    request.body.assetId,
  );
  return reply.code(200).send({ suggestion });
}

export async function postAssistAccept(
  request: FastifyRequest<{
    Params: { action: string };
    Body: { entryId: string; value: string; usageId?: string; suggestion?: string };
  }>,
  reply: FastifyReply,
) {
  const { admin, access } = accessFor(request);
  const action = getAssistAction(request.params.action);
  if (!action) throw new NotFoundError({ messageKey: "assist.action_unknown" });
  if (!hasCapability(admin.capabilities, action.capability)) {
    throw new ForbiddenError({ messageKey: "auth.you_do_not_have_permission_to" });
  }
  const accepted = await acceptSuggestion(
    action.key,
    request.body.entryId,
    request.body.value,
    admin.id,
    access,
    // What `POST /admin/entries/{id}/unpublish` asks for (#258), or null without it.
    permissionGranted(admin.grants, "content.*.publish")
      ? adminAccess(admin, "content.*.publish")
      : null,
    { usageId: request.body.usageId, suggestion: request.body.suggestion },
  );
  return reply.code(200).send({ accepted });
}

/** The operator's explicit "no" to a suggestion (M61 T61.4) — a verdict, not a write. */
export async function postAssistDiscard(
  request: FastifyRequest<{ Body: { usageId: string } }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  return reply.code(200).send(
    await discardSuggestion(request.body.usageId, {
      id: admin.id,
      capabilities: admin.capabilities,
    }),
  );
}
