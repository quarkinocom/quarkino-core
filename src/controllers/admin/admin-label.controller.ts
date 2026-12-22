import type { FastifyReply, FastifyRequest } from "fastify";
import {
  assignLabel,
  createLabel,
  deleteLabel,
  labelOperators,
  labelsFor,
  labelsOnRecord,
  listLabels,
  removeLabel,
  setLabelOperators,
  updateLabel,
  type LabelInput,
  type LabelUpdate,
} from "../../services/labels/label.service.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { adminAccess } from "../../services/authz/admin-access.js";

/** Admin label CRUD and assignment (M37 T37.4a). */
function actor(request: FastifyRequest) {
  const admin = request.adminUser!;
  return {
    id: admin.id,
    capabilities: admin.capabilities,
    // `content:manage` is the capability the label screen itself is guarded by;
    // the per-owner-type capability is checked separately, against the type in
    // the path. This reach is what decides which ROWS the caller can mark.
    reach: adminAccess(admin, "content:manage"),
  };
}

export async function getLabels(
  request: FastifyRequest<{ Querystring: ListQueryInput }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(await listLabels(actor(request), request.query, await resolveRequestLocale(request)));
}

export async function postLabel(
  request: FastifyRequest<{ Body: LabelInput }>,
  reply: FastifyReply,
) {
  return reply.code(201).send(await createLabel(actor(request), request.body));
}

/** Rename a label and name it in other languages (#133). */
export async function patchLabel(
  request: FastifyRequest<{ Params: { id: string }; Body: LabelUpdate }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(
      await updateLabel(
        actor(request),
        request.params.id,
        request.body,
        await resolveRequestLocale(request),
      ),
    );
}

/** The labels on one record, with whether the caller may apply each (#133). */
export async function getLabelsOnRecord(
  request: FastifyRequest<{ Params: { ownerType: string; ownerId: string } }>,
  reply: FastifyReply,
) {
  const { ownerType, ownerId } = request.params;
  return reply.code(200).send({
    labels: await labelsOnRecord(
      actor(request),
      ownerType,
      ownerId,
      await resolveRequestLocale(request),
    ),
  });
}

export async function deleteLabelById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  await deleteLabel(actor(request), request.params.id);
  return reply.code(204).send();
}

export async function putLabelAssignment(
  request: FastifyRequest<{ Params: { key: string; ownerType: string; ownerId: string } }>,
  reply: FastifyReply,
) {
  const { key, ownerType, ownerId } = request.params;
  await assignLabel(actor(request), key, ownerType, ownerId);
  return reply.code(200).send({ labels: await labelsFor(ownerType, ownerId) });
}

export async function deleteLabelAssignment(
  request: FastifyRequest<{ Params: { key: string; ownerType: string; ownerId: string } }>,
  reply: FastifyReply,
) {
  const { key, ownerType, ownerId } = request.params;
  await removeLabel(actor(request), key, ownerType, ownerId);
  return reply.code(200).send({ labels: await labelsFor(ownerType, ownerId) });
}

/** Who may use a label (M56 T56.7, #227). Empty means everyone. */
export async function getLabelOperators(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const userIds = await labelOperators(actor(request), request.params.id);
  return reply.code(200).send({ userIds });
}

/** Replace a label's operator list. The end state, not a diff. */
export async function putLabelOperators(
  request: FastifyRequest<{ Params: { id: string }; Body: { userIds: string[] } }>,
  reply: FastifyReply,
) {
  const userIds = await setLabelOperators(actor(request), request.params.id, request.body.userIds);
  return reply.code(200).send({ userIds });
}
