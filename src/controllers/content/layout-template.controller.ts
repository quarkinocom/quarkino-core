import { AuditAction, AuditTargetType, recordAudit } from "../../services/audit/audit.service.js";
import type { FastifyReply, FastifyRequest } from "fastify";
import {
  applyTemplateToEntry,
  captureTemplateFromEntry,
  createLayoutTemplate,
  deleteLayoutTemplate,
  getTemplate,
  listLayoutTemplates,
  updateLayoutTemplate,
  type TemplateRowSpec,
} from "../../services/content/layout/layout-template.service.js";
import { toLayoutTemplateDTO } from "../../models/content/layout-template.mappers.js";
import { adminAccess } from "../../services/authz/admin-access.js";
import { pageMeta, resolvePage } from "../../utils/pagination.js";
import type { TemplateFilters } from "../../repositories/content/layout-template.repository.js";
import type { ListQueryInput } from "../../utils/list-query.js";

export async function getTemplates(
  request: FastifyRequest<{ Querystring: ListQueryInput & TemplateFilters }>,
  reply: FastifyReply,
) {
  const { items, total } = await listLayoutTemplates(request.query);
  return reply.code(200).send({
    templates: items.map(toLayoutTemplateDTO),
    ...pageMeta(total, resolvePage(request.query)),
  });
}

export async function getTemplateById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send({ template: toLayoutTemplateDTO(await getTemplate(request.params.id)) });
}

export async function postTemplate(
  request: FastifyRequest<{
    Body: {
      key: string;
      name: string;
      description?: string | null;
      contentTypeId?: string | null;
      rows?: TemplateRowSpec[];
    };
  }>,
  reply: FastifyReply,
) {
  const template = await createLayoutTemplate(
    request.body,
    {},
    adminAccess(request.adminUser!, "layout_templates.create"),
  );
  await audited(request, template, "create");
  return reply.code(201).send({ template: toLayoutTemplateDTO(template) });
}

export async function patchTemplate(
  request: FastifyRequest<{
    Params: { id: string };
    Body: { name?: string; description?: string | null; contentTypeId?: string | null };
  }>,
  reply: FastifyReply,
) {
  const template = await updateLayoutTemplate(
    request.params.id,
    request.body,
    adminAccess(request.adminUser!, "layout_templates.edit"),
  );
  await audited(request, template, "update", { fields: Object.keys(request.body) });
  return reply.code(200).send({ template: toLayoutTemplateDTO(template) });
}

export async function deleteTemplate(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const template = await deleteLayoutTemplate(
    request.params.id,
    adminAccess(request.adminUser!, "layout_templates.destroy"),
  );
  await audited(request, template, "delete");
  return reply.code(204).send();
}

export async function postTemplateCapture(
  request: FastifyRequest<{
    Body: {
      entryId: string;
      key: string;
      name: string;
      description?: string | null;
    };
  }>,
  reply: FastifyReply,
) {
  // The route's own permission gates the TEMPLATE; the organisation reach
  // over the ENTRY being read comes from the content permission, because
  // that is the resource this reads (#966).
  //
  // 🔴 It said `content_types.view`, which is not the entry's family (#1097):
  // `content_types.*` is the right to decide what a content type IS, and this
  // reads a page. The comment above was already true and the code below did not
  // match it. This is the one deliberate gate≠reach pair in the codebase and it
  // is declared as such in `gate-matches-reach.test.ts` — the exemption exists
  // because two RESOURCES are in play, not because the permission was a guess.
  const access = adminAccess(request.adminUser!, "content.*.view");
  const template = await captureTemplateFromEntry(
    request.body,
    access,
    // The template is what is created, so the reach is the route's own permission.
    adminAccess(request.adminUser!, "layout_templates.create"),
  );
  await audited(request, template, "capture", { fromEntryId: request.body.entryId });
  return reply.code(201).send({ template: toLayoutTemplateDTO(template) });
}

export async function postTemplateApply(
  request: FastifyRequest<{
    Params: { id: string };
    Body: { templateId: string; mode?: "append" | "replace" };
  }>,
  reply: FastifyReply,
) {
  const applied = await applyTemplateToEntry(
    request.params.id,
    request.body.templateId,
    request.body.mode,
    adminAccess(request.adminUser!, "content.*.edit"),
  );
  // What HAPPENED is stated rather than inferred (T46.2a AC3): an editor who
  // asked for `replace` should read back how much was discarded.
  return reply.code(200).send({ applied });
}

/** Who made, changed or deleted a template that every organisation is offered (#341). */
async function audited(
  request: FastifyRequest,
  template: { id: string; key: string; name: string },
  operation: "create" | "capture" | "update" | "delete",
  detail: { fields?: string[]; fromEntryId?: string } = {},
): Promise<void> {
  await recordAudit(
    {
      actorId: request.adminUser!.id,
      action: AuditAction.LayoutTemplateWrite,
      targetType: AuditTargetType.LayoutTemplate,
      targetId: template.id,
      metadata: { operation, key: template.key, name: template.name, ...detail },
    },
    request.log,
  );
}
