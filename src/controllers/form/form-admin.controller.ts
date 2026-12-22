import type { FastifyReply, FastifyRequest } from "fastify";
import { labelsVisibleOn, withLabelFilter } from "../../services/labels/label.service.js";
import {
  createField,
  createNewForm,
  editField,
  editForm,
  getField,
  listFormsUsingField,
  getForm,
  listAllForms,
  listFields,
  removeField,
  removeForm,
} from "../../services/form/form-admin.service.js";
import type {
  CreateFieldBody,
  CreateFormBody,
  ListFieldsQuery,
  UpdateFieldBody,
  UpdateFormBody,
} from "../../models/form/form.types.js";
import type { PageRequest } from "../../utils/pagination.js";
import { adminAccess } from "../../services/authz/admin-access.js";

// ---- fields ----

export async function getFields(
  request: FastifyRequest<{ Querystring: ListFieldsQuery & PageRequest }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await listFields(request.query));
}

export async function postField(
  request: FastifyRequest<{ Body: CreateFieldBody }>,
  reply: FastifyReply,
) {
  return reply.code(201).send({
    field: await createField(
      request.body,
      adminAccess(request.adminUser!, "forms.create"),
      request.adminUser!.id,
    ),
  });
}

export async function getFieldById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply.code(200).send({ field: await getField(request.params.id) });
}

export async function getFieldForms(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(await listFormsUsingField(request.params.id, request.adminUser!.organization.id));
}

export async function patchField(
  request: FastifyRequest<{ Params: { id: string }; Body: UpdateFieldBody }>,
  reply: FastifyReply,
) {
  return reply.code(200).send({
    field: await editField(
      request.params.id,
      request.body,
      adminAccess(request.adminUser!, "forms.edit"),
      request.adminUser!.id,
    ),
  });
}

export async function deleteFieldById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  await removeField(
    request.params.id,
    adminAccess(request.adminUser!, "forms.destroy"),
    request.adminUser!.id,
  );
  return reply.code(204).send();
}

// ---- forms ----

export async function getForms(
  request: FastifyRequest<{ Querystring: PageRequest & { label?: string } }>,
  reply: FastifyReply,
) {
  const query = await withLabelFilter(request.query, "forms", request.adminUser!.id);
  return reply.code(200).send(await listAllForms(query, request.adminUser!.organization.id));
}

export async function postForm(
  request: FastifyRequest<{ Body: CreateFormBody }>,
  reply: FastifyReply,
) {
  return reply
    .code(201)
    .send({
      form: await createNewForm(
        request.body,
        request.adminUser!.organization.id,
        request.adminUser!.id,
      ),
    });
}

export async function getFormById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const form = await getForm(request.params.id, request.adminUser!.organization.id);
  const labels = await labelsVisibleOn(request.adminUser!.id, "forms", request.params.id);
  return reply.code(200).send({ form, labels });
}

export async function patchForm(
  request: FastifyRequest<{ Params: { id: string }; Body: UpdateFormBody }>,
  reply: FastifyReply,
) {
  return reply.code(200).send({
    form: await editForm(
      request.params.id,
      request.body,
      request.adminUser!.organization.id,
      request.adminUser!.id,
    ),
  });
}

export async function deleteFormById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  await removeForm(request.params.id, request.adminUser!.organization.id, request.adminUser!.id);
  return reply.code(204).send();
}
