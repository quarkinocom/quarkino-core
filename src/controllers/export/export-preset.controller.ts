import type { FastifyReply, FastifyRequest } from "fastify";
import {
  editPreset,
  getPreset,
  listPresets,
  removePreset,
  savePreset,
  type PresetActor,
} from "../../services/export/presets.js";

/**
 * Saved column sets (M57 T57.7, #376).
 *
 * Five ordinary CRUD routes over a private record. The interesting part is not
 * here — it is that a preset resolves to a plain list of column keys BEFORE the
 * export gate runs, so it confers nothing (D57.7). This file only stores and
 * returns them.
 *
 * ## There is no owner parameter on any route, and that absence is the design
 *
 * The owner is the authenticated session, always, and it travels into the
 * repository's `where` rather than being checked after the read. So there is no
 * ownership check to forget, and somebody else's preset is a 404 that cannot be
 * told apart from an id which never existed.
 */

/** The acting admin, in the shape the preset service takes. */
function actorFrom(request: FastifyRequest): PresetActor {
  const admin = request.adminUser!;
  return { id: admin.id, grants: admin.grants, organizationId: admin.organization.id };
}

export async function listExportPresets(
  request: FastifyRequest<{ Querystring: { exporterKey?: string } }>,
  reply: FastifyReply,
) {
  const presets = await listPresets(actorFrom(request), request.query.exporterKey);
  return reply.code(200).send({ presets });
}

export async function getExportPreset(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const preset = await getPreset(request.params.id, actorFrom(request));
  return reply.code(200).send({ preset });
}

export interface CreateExportPresetBody {
  exporterKey: string;
  name: string;
  columnKeys: string[];
}

export async function createExportPreset(
  request: FastifyRequest<{ Body: CreateExportPresetBody }>,
  reply: FastifyReply,
) {
  const preset = await savePreset(request.body, actorFrom(request));
  return reply.code(201).send({ preset });
}

export interface UpdateExportPresetBody {
  name?: string;
  columnKeys?: string[];
}

export async function updateExportPreset(
  request: FastifyRequest<{ Params: { id: string }; Body: UpdateExportPresetBody }>,
  reply: FastifyReply,
) {
  const preset = await editPreset(request.params.id, request.body, actorFrom(request));
  return reply.code(200).send({ preset });
}

export async function deleteExportPreset(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  await removePreset(request.params.id, actorFrom(request));
  return reply.code(204).send();
}
