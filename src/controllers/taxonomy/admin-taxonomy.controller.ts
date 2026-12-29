import type { FastifyReply, FastifyRequest } from "fastify";
import { labelsVisibleOn, withLabelFilter } from "../../services/labels/label.service.js";
import {
  createTaxonomyForAdmin,
  deleteTaxonomyForAdmin,
  getTaxonomyDetailForAdmin,
  listTaxonomiesForAdmin,
  updateTaxonomyForAdmin,
} from "../../services/taxonomy/taxonomy-admin.service.js";
import {
  createTermForAdmin,
  deleteTermForAdmin,
  listTermsForAdmin,
  reorderTermsForAdmin,
  translateTermForAdmin,
  updateTermForAdmin,
  type CreateTermInput,
  type ListTermsQuery,
  type TermTranslationInput,
  type UpdateTermInput,
} from "../../services/taxonomy/term-admin.service.js";
import {
  AuditAction,
  AuditTargetType,
  recordAudit,
  type AuditActionValue,
} from "../../services/audit/audit.service.js";
import type { PageRequest } from "../../utils/pagination.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { adminAccess } from "../../services/authz/admin-access.js";

function audit(request: FastifyRequest, action: AuditActionValue, id: string) {
  return recordAudit(
    { actorId: request.user.userId, action, targetType: AuditTargetType.Taxonomy, targetId: id },
    request.log,
  );
}

function auditTerm(
  request: FastifyRequest,
  action: AuditActionValue,
  id: string,
  taxonomyId: string,
) {
  return recordAudit(
    {
      actorId: request.user.userId,
      action,
      targetType: AuditTargetType.Term,
      targetId: id,
      metadata: { taxonomyId },
    },
    request.log,
  );
}

export async function getTerms(
  request: FastifyRequest<{ Querystring: ListTermsQuery }>,
  reply: FastifyReply,
) {
  const locale = await resolveRequestLocale(request);
  return reply.code(200).send(await listTermsForAdmin(request.query, locale));
}

interface TaxonomyBody {
  key?: string;
  name?: string;
  description?: string | null;
  hierarchical?: boolean;
  contentTypeKeys?: string[];
  isActive?: boolean;
  pathPattern?: string | null;
}

export async function getTaxonomies(
  request: FastifyRequest<{ Querystring: PageRequest & { label?: string } }>,
  reply: FastifyReply,
) {
  const query = await withLabelFilter(request.query, "taxonomies", request.adminUser!.id);
  return reply.code(200).send(await listTaxonomiesForAdmin(query));
}

export async function getTaxonomy(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const taxonomy = await getTaxonomyDetailForAdmin(request.params.id);
  const labels = await labelsVisibleOn(request.adminUser!.id, "taxonomies", request.params.id);
  return reply.code(200).send({ taxonomy, labels });
}

export async function postTaxonomy(
  request: FastifyRequest<{ Body: TaxonomyBody & { key: string; name: string } }>,
  reply: FastifyReply,
) {
  const taxonomy = await createTaxonomyForAdmin(
    request.body,
    adminAccess(request.adminUser!, "taxonomy.create"),
  );
  await audit(request, AuditAction.TaxonomyCreate, taxonomy.id);
  return reply.code(201).send({ taxonomy });
}

export async function patchTaxonomy(
  request: FastifyRequest<{
    Params: { id: string };
    Body: TaxonomyBody & { redirectOldAddresses?: boolean };
  }>,
  reply: FastifyReply,
) {
  const taxonomy = await updateTaxonomyForAdmin(
    request.params.id,
    request.body,
    adminAccess(request.adminUser!, "taxonomy.edit"),
  );
  await audit(request, AuditAction.TaxonomyUpdate, taxonomy.id);
  return reply.code(200).send({ taxonomy });
}

export async function deleteTaxonomyHandler(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  await deleteTaxonomyForAdmin(
    request.params.id,
    adminAccess(request.adminUser!, "taxonomy.destroy"),
  );
  await audit(request, AuditAction.TaxonomyDelete, request.params.id);
  return reply.code(204).send();
}

// --- terms -----------------------------------------------------------------

export async function postTerm(
  request: FastifyRequest<{ Params: { id: string }; Body: CreateTermInput }>,
  reply: FastifyReply,
) {
  const term = await createTermForAdmin(
    request.params.id,
    request.body,
    adminAccess(request.adminUser!, "taxonomy.create"),
  );
  await auditTerm(request, AuditAction.TermCreate, term.id, request.params.id);
  return reply.code(201).send({ term });
}

export async function patchTerm(
  request: FastifyRequest<{ Params: { id: string; termId: string }; Body: UpdateTermInput }>,
  reply: FastifyReply,
) {
  const term = await updateTermForAdmin(
    request.params.id,
    request.params.termId,
    request.body,
    adminAccess(request.adminUser!, "taxonomy.edit"),
  );
  await auditTerm(request, AuditAction.TermUpdate, term.id, request.params.id);
  return reply.code(200).send({ term });
}

export async function deleteTermHandler(
  request: FastifyRequest<{ Params: { id: string; termId: string } }>,
  reply: FastifyReply,
) {
  await deleteTermForAdmin(
    request.params.id,
    request.params.termId,
    adminAccess(request.adminUser!, "taxonomy.destroy"),
  );
  await auditTerm(request, AuditAction.TermDelete, request.params.termId, request.params.id);
  return reply.code(204).send();
}

export async function patchReorderTerms(
  request: FastifyRequest<{
    Params: { id: string };
    Body: { parentId?: string | null; orderedTermIds: string[] };
  }>,
  reply: FastifyReply,
) {
  const taxonomy = await reorderTermsForAdmin(
    request.params.id,
    request.body.parentId ?? null,
    request.body.orderedTermIds,
    adminAccess(request.adminUser!, "taxonomy.edit"),
  );
  await auditTerm(request, AuditAction.TermReorder, request.params.id, request.params.id);
  return reply.code(200).send({ taxonomy });
}

/** PUT a term's name/description translation for a locale (M28 T28.6). */
export async function putTermTranslation(
  request: FastifyRequest<{
    Params: { id: string; termId: string; locale: string };
    Body: TermTranslationInput;
  }>,
  reply: FastifyReply,
) {
  const term = await translateTermForAdmin(
    request.params.id,
    request.params.termId,
    request.params.locale,
    request.body,
    adminAccess(request.adminUser!, "taxonomy.edit"),
  );
  await auditTerm(request, AuditAction.TermUpdate, request.params.termId, request.params.id);
  return reply.code(200).send({ term });
}
