import type { FastifyInstance } from "fastify";
import { AuditAction, AuditTargetType, recordAudit } from "../../services/audit/audit.service.js";
import { prisma } from "../../database/prisma.js";
import { UnauthorizedError } from "../../utils/app-error.js";
import { acceptInvitation } from "../../services/organization/invitation.service.js";
import { resolveMemberships } from "../../services/organization/membership.service.js";
import {
  acceptInvitationParamsSchema,
  acceptInvitationResponseSchema,
  myOrganizationsResponseSchema,
} from "../../models/admin/organization.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * The organisations a person belongs to, and redeeming an invitation
 * (M33 T33.4c).
 *
 * On `/me` rather than `/admin` on purpose: belonging to a company is a
 * property of the ACCOUNT, not an administrative act, and the invitee may not
 * be an administrator anywhere — the commonest case is somebody with no
 * back-office role at all being added as a customer's staff member. Putting
 * acceptance behind an admin guard would make the ordinary case unreachable.
 *
 * `GET /me/organizations` is the switcher list T33.4b deliberately left out:
 * `GET /admin/me` says which organisation answered this request, and this says
 * which ones the caller could switch to. Two questions, two places.
 */
export default function meOrganizationRoutes(fastify: FastifyInstance) {
  const sec = [{ cookieAuth: [] }];

  fastify.get(
    "/organizations",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["profile"],
        summary: "The organizations this account belongs to",
        operationId: "listMyOrganizations",
        description:
          "The values a client may send in `X-Organization`. Every account is a member of the " +
          "root organization, which is the default when the header is absent. `status` is the " +
          "EFFECTIVE status: that of the membership, narrowed by its end date and by the " +
          "organization's — a membership in a suspended or archived organization reads " +
          "`SUSPENDED` whatever the membership itself says, because that is what the " +
          "acting-organization resolution will honour.",
        security: sec,
        response: { 200: myOrganizationsResponseSchema, 401: errorRef },
      },
    },
    async (request, reply) => {
      const memberships = await resolveMemberships(request.user.userId);
      return reply.code(200).send({
        organizations: memberships.map((m) => ({
          id: m.organizationId,
          key: m.organizationKey,
          name: m.organizationName,
          isRoot: m.isRoot,
          roleId: m.roleId,
          // The EFFECTIVE status, so a client never offers a context that the
          // acting-organisation resolution would then refuse.
          status: m.effective,
        })),
      });
    },
  );

  fastify.post<{ Params: { token: string } }>(
    "/organizations/invitations/:token/accept",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["profile"],
        summary: "Accept an invitation to join an organization",
        operationId: "acceptMyOrganizationInvitation",
        description:
          "The caller must be signed in as the invited address. An invitee with no account signs " +
          "in first — OTP creates one — which keeps the emailed token a claim to be matched " +
          "rather than a credential that mints an account. Single-use: replaying it returns 410.",
        security: sec,
        params: acceptInvitationParamsSchema,
        response: {
          200: acceptInvitationResponseSchema,
          400: errorRef,
          401: errorRef,
          404: errorRef,
          410: errorRef,
        },
      },
    },
    async (request, reply) => {
      const user = await prisma.user.findUnique({
        where: { id: request.user.userId },
        select: { id: true, email: true },
      });
      if (!user)
        throw new UnauthorizedError({ messageKey: "auth.missing_or_invalid_access_token" });
      const result = await acceptInvitation(request.params.token, {
        id: user.id,
        email: user.email,
      });
      await recordAudit(
        {
          actorId: request.user.userId,
          action: AuditAction.OrganizationInvitationAccept,
          targetType: AuditTargetType.Organization,
          targetId: result.organizationId,
          organizationId: result.organizationId,
          metadata: { userId: user.id },
        },
        request.log,
      );
      return reply.code(200).send(result);
    },
  );
}
