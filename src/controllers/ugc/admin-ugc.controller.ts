import type { FastifyReply, FastifyRequest } from "fastify";
import { labelsVisibleOn, withLabelFilter } from "../../services/labels/label.service.js";
import { adminAccess } from "../../services/authz/admin-access.js";
import {
  getUgcForAdmin,
  listProfilesForAdmin,
  listUgcForAdmin,
  moderateProfile,
  moderateUgc,
  replyToUgc,
  setUgcPrivate,
} from "../../services/ugc/ugc-admin.service.js";
import type { UgcKind, UgcStatus } from "../../generated/prisma/enums.js";

/**
 * The moderator, and how far they reach (#957, #1062).
 *
 * The reach is built from the permission the route itself declares, not from a
 * shared constant: `ugc.process` and `ugc.edit` can be granted with different
 * organisation reach, and the point of this repair is that the by-id
 * operations stop being wider than the queue beside them.
 */
function actor(request: FastifyRequest, permission: string) {
  return { id: request.adminUser!.id, reach: adminAccess(request.adminUser!, permission) };
}

export async function listUgc(
  request: FastifyRequest<{
    Querystring: {
      status?: UgcStatus;
      kind?: UgcKind;
      entryId?: string;
      userId?: string;
      reportedOnly?: boolean;
      label?: string;
      page?: number;
      pageSize?: number;
    };
  }>,
  reply: FastifyReply,
) {
  const q = request.query;
  const page = Math.max(q.page ?? 1, 1);
  const take = Math.min(Math.max(q.pageSize ?? 20, 1), 100);
  const { labelledIds } = await withLabelFilter(q, "ugc", request.adminUser!.id);
  const result = await listUgcForAdmin({
    organizationId: request.adminUser!.organization.id,
    status: q.status,
    kind: q.kind,
    entryId: q.entryId,
    userId: q.userId,
    reportedOnly: q.reportedOnly,
    ...(labelledIds ? { ids: labelledIds } : {}),
    take,
    skip: (page - 1) * take,
  });
  // 🔴 The queue paged its QUERY and not its ANSWER (#531 AC9) — `take` and
  // `skip` computed here, `{items, total}` back, and nothing saying which page
  // arrived. Open root, so no schema for the rule to read.
  return reply
    .header("cache-control", "private, no-store")
    .code(200)
    .send({ ...result, page, pageSize: take });
}

export async function getUgcDetail(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const detail = await getUgcForAdmin(
    request.params.id,
    request.adminUser!.organization.id,
    adminAccess(request.adminUser!, "ugc.view"),
  );
  const labels = await labelsVisibleOn(request.adminUser!.id, "ugc", request.params.id);
  return reply
    .header("cache-control", "private, no-store")
    .code(200)
    .send({ ...detail, labels });
}

export async function patchModerate(
  request: FastifyRequest<{ Params: { id: string }; Body: { status: UgcStatus; note?: string } }>,
  reply: FastifyReply,
) {
  const updated = await moderateUgc(actor(request, "ugc.process"), request.params.id, request.body);
  return reply.header("cache-control", "private, no-store").code(200).send(updated);
}

export async function postAdminReply(
  request: FastifyRequest<{
    Params: { id: string };
    Body: { bodySource: string; bodyFormat?: string };
  }>,
  reply: FastifyReply,
) {
  const created = await replyToUgc(actor(request, "ugc.process"), request.params.id, request.body);
  return reply.header("cache-control", "private, no-store").code(201).send(created);
}

export async function patchPrivate(
  request: FastifyRequest<{ Params: { id: string }; Body: { isPrivate: boolean } }>,
  reply: FastifyReply,
) {
  const updated = await setUgcPrivate(
    actor(request, "ugc.edit"),
    request.params.id,
    request.body.isPrivate,
  );
  return reply.header("cache-control", "private, no-store").code(200).send(updated);
}

export async function listAdminProfiles(
  request: FastifyRequest<{
    Querystring: { status?: UgcStatus; page?: number; pageSize?: number };
  }>,
  reply: FastifyReply,
) {
  const result = await listProfilesForAdmin(actor(request, "ugc.list").reach, request.query);
  return reply.header("cache-control", "private, no-store").code(200).send(result);
}

export async function patchProfileModerate(
  request: FastifyRequest<{
    Params: { userId: string };
    Body: { status: UgcStatus; note?: string };
  }>,
  reply: FastifyReply,
) {
  const updated = await moderateProfile(
    actor(request, "ugc.edit"),
    request.params.userId,
    request.body,
  );
  return reply.header("cache-control", "private, no-store").code(200).send(updated);
}
