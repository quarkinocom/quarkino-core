import type { FastifyReply, FastifyRequest } from "fastify";
import {
  getDepartmentSettings,
  putDepartmentSettings,
} from "../../services/helpdesk/routing/department-settings.service.js";

/**
 * `/admin/helpdesk/departments/{id}/settings` (#182 C8): a team's helpdesk
 * settings, in the acting organisation.
 */

type Params = { id: string };

export async function getDepartmentSettingsById(
  request: FastifyRequest<{ Params: Params }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(await getDepartmentSettings(request.adminUser!.organization.id, request.params.id));
}

export async function putDepartmentSettingsById(
  request: FastifyRequest<{ Params: Params; Body: { routingStrategy: string } }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  return reply
    .code(200)
    .send(
      await putDepartmentSettings(
        admin.organization.id,
        admin.id,
        request.params.id,
        request.body,
        request.log,
      ),
    );
}
