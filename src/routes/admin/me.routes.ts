import type { FastifyInstance } from "fastify";
import { errorRef } from "../../models/common.schemas.js";
import { resolveActorAuthorityIn } from "../../services/authz/guards.js";

/**
 * The signed-in admin's own identity + capabilities — so the back-office panel
 * can show/hide sections by permission. Any authenticated admin may read it (no
 * capability required); the payload is derived from the roles they hold.
 *
 * Since T33.4b it also echoes the organisation the request acted as, because
 * `capabilities` is now an answer ABOUT that context rather than about the
 * account: a panel that renders the set without saying where it applies is
 * showing the operator a claim it cannot check. The list of organisations they
 * could switch TO is the membership surface's (T33.4c), not this route's.
 */
export default function adminMeRoutes(fastify: FastifyInstance) {
  fastify.get(
    "/me",
    {
      onRequest: fastify.authenticateAdmin,
      schema: {
        tags: ["admin"],
        summary: "The current admin's identity + capabilities",
        operationId: "getCurrentAdmin",
        security: [{ cookieAuth: [] }],
        response: {
          200: {
            type: "object",
            properties: {
              id: { type: "string" },
              email: { type: ["string", "null"] },
              firstName: { type: ["string", "null"] },
              lastName: { type: ["string", "null"] },
              role: { type: "string" },
              roles: { type: "array", maxItems: 50, items: { type: "string" } },
              level: {
                type: "integer",
                description:
                  "The rank of the highest role held here. An act on a role, or on somebody who " +
                  "holds one, asks for a rank above theirs (`level` of the roles list).",
              },
              capabilities: { type: "array", items: { type: "string" } },
              permissions: {
                type: "array",
                items: { type: "string" },
                description:
                  "The capabilities expanded to permissions, as the guards read them: what an " +
                  "operation\u2019s `x-permission` is compared with. A segment may be `*`, which " +
                  "matches exactly one, and a `:scope` suffix narrows the rows reached, never " +
                  "whether the operation may be called.",
              },
              organization: {
                type: "object",
                properties: {
                  id: { type: "string" },
                  key: { type: "string" },
                  name: { type: "string" },
                  isRoot: { type: "boolean" },
                },
              },
            },
          },
          401: errorRef,
          403: errorRef,
        },
      },
    },
    async (request, reply) => {
      const admin = request.adminUser!;
      const { level } = await resolveActorAuthorityIn(admin.id, admin.organization.id);
      return reply.code(200).send({
        id: admin.id,
        email: admin.email,
        firstName: admin.firstName,
        lastName: admin.lastName,
        role: "ADMIN",
        roles: admin.roleKeys,
        level,
        capabilities: [...admin.capabilities],
        permissions: [...admin.grants],
        organization: {
          id: admin.organization.id,
          key: admin.organization.key,
          name: admin.organization.name,
          isRoot: admin.organization.isRoot,
        },
      });
    },
  );
}
