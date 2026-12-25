import type { FastifyReply, FastifyRequest } from "fastify";
import type { Prisma } from "../../generated/prisma/client.js";
import { AuditAction, AuditTargetType, recordAudit } from "../../services/audit/audit.service.js";
import {
  addMember,
  createDepartment,
  deleteDepartment,
  getDepartment,
  listDepartments,
  listMembers,
  removeMember,
  updateDepartment,
  updateMember,
  type CreateDepartmentInput,
  type UpdateDepartmentInput,
} from "../../services/department/department.service.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import type { PageRequest } from "../../utils/pagination.js";

/**
 * `/admin/departments` (#181): the acting organisation's teams.
 *
 * Every handler reads the organisation from `request.adminUser.organization`,
 * which `authenticateAdmin` resolved from `X-Organization`: the path never
 * names one, so a caller cannot reach another organisation's team by its id.
 */

type Params = { id: string };
type MemberParams = { id: string; userId: string };

function orgOf(request: FastifyRequest): string {
  return request.adminUser!.organization.id;
}

async function audit(
  request: FastifyRequest,
  action: (typeof AuditAction)[keyof typeof AuditAction],
  departmentId: string,
  metadata: Prisma.InputJsonObject,
) {
  await recordAudit(
    {
      actorId: request.adminUser!.id,
      action,
      targetType: AuditTargetType.Department,
      targetId: departmentId,
      metadata,
    },
    request.log,
  );
}

export async function getDepartments(
  request: FastifyRequest<{ Querystring: ListQueryInput }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await listDepartments(orgOf(request), request.query));
}

export async function getDepartmentById(
  request: FastifyRequest<{ Params: Params }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await getDepartment(orgOf(request), request.params.id));
}

export async function postDepartment(
  request: FastifyRequest<{ Body: CreateDepartmentInput }>,
  reply: FastifyReply,
) {
  const result = await createDepartment(orgOf(request), request.body);
  await audit(request, AuditAction.DepartmentCreate, result.department.id, {
    key: result.department.key,
  });
  return reply.code(201).send(result);
}

export async function patchDepartment(
  request: FastifyRequest<{ Params: Params; Body: UpdateDepartmentInput }>,
  reply: FastifyReply,
) {
  const { before, department, reassigned } = await updateDepartment(
    orgOf(request),
    request.params.id,
    request.body,
  );
  const changed = Object.keys(request.body).filter(
    (field) =>
      field !== "reassignTo" &&
      JSON.stringify(before[field as keyof typeof before]) !==
        JSON.stringify(department[field as keyof typeof department]),
  );
  // Nothing changed is nothing to record (F-310): the log must not show an edit
  // that left the row as it was.
  if (changed.length > 0) {
    await audit(request, AuditAction.DepartmentUpdate, department.id, {
      key: department.key,
      changed,
      // #182 C8: where a deactivation moved the open work, and how much.
      ...(reassigned ? { reassignedTo: reassigned.to, moved: reassigned.moved } : {}),
    });
  }
  return reply.code(200).send({ department });
}

export async function deleteDepartmentById(
  request: FastifyRequest<{ Params: Params }>,
  reply: FastifyReply,
) {
  const { department } = await deleteDepartment(orgOf(request), request.params.id);
  await audit(request, AuditAction.DepartmentDelete, department.id, { key: department.key });
  return reply.code(204).send();
}

export async function getDepartmentMembers(
  request: FastifyRequest<{ Params: Params; Querystring: PageRequest }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await listMembers(orgOf(request), request.params.id, request.query));
}

export async function postDepartmentMember(
  request: FastifyRequest<{ Params: Params; Body: { userId: string; isLead?: boolean } }>,
  reply: FastifyReply,
) {
  const result = await addMember(orgOf(request), request.params.id, request.body);
  await audit(request, AuditAction.DepartmentMemberAdd, request.params.id, {
    userId: result.member.userId,
    isLead: result.member.isLead,
  });
  return reply.code(201).send(result);
}

export async function patchDepartmentMember(
  request: FastifyRequest<{ Params: MemberParams; Body: { isLead: boolean } }>,
  reply: FastifyReply,
) {
  const { before, member } = await updateMember(
    orgOf(request),
    request.params.id,
    request.params.userId,
    request.body,
  );
  if (before !== member.isLead) {
    await audit(request, AuditAction.DepartmentMemberUpdate, request.params.id, {
      userId: member.userId,
      isLead: member.isLead,
    });
  }
  return reply.code(200).send({ member });
}

export async function deleteDepartmentMember(
  request: FastifyRequest<{ Params: MemberParams }>,
  reply: FastifyReply,
) {
  await removeMember(orgOf(request), request.params.id, request.params.userId);
  await audit(request, AuditAction.DepartmentMemberRemove, request.params.id, {
    userId: request.params.userId,
  });
  return reply.code(204).send();
}
