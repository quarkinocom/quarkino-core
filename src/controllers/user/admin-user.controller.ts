import { summariesForPerson, type SummaryReader } from "../../services/user/person-summary.js";
import { absorbAccountForOperator } from "../../services/account/merge/operator.js";
import { labelsVisibleOn, withLabelFilter } from "../../services/labels/label.service.js";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Prisma } from "../../generated/prisma/client.js";
import type { UserRole, UserStatus } from "../../generated/prisma/enums.js";
import {
  activateUserForAdmin,
  changeUserEmailForAdmin,
  changeUserRoleForAdmin,
  createUserForAdmin,
  deactivateUserForAdmin,
  deleteUserAddressForAdmin,
  deleteUserForAdmin,
  exportUsersCsv,
  readUserForAdmin,
  listUserAddressesForAdmin,
  listUsersForAdmin,
  overridePhoneForAdmin,
  updateUserForAdmin,
} from "../../services/user/admin-user.service.js";
import { orgScopeFor } from "../../services/authz/scope.js";
import { ROOT_ORGANIZATION_ID } from "../../services/organization/constants.js";
import type {
  ChangeUserEmailBody,
  ChangeUserRoleBody,
  CreateUserBody,
} from "../../services/user/admin-user.service.js";
import {
  AuditAction,
  AuditTargetType,
  recordAudit,
  type AuditActionValue,
} from "../../services/audit/audit.service.js";
import { recordBulkExport } from "../../services/audit/bulk-export-audit.js";
import type { UpdateProfileBody } from "../../models/account/profile.types.js";
import type { PageRequest } from "../../utils/pagination.js";

/** Records a user-targeted admin action, actor taken from the verified session. */
function auditUser(
  request: FastifyRequest,
  action: AuditActionValue,
  targetId: string,
  metadata?: Record<string, unknown>,
) {
  return recordAudit(
    {
      actorId: request.user.userId,
      action,
      targetType: AuditTargetType.User,
      targetId,
      ...(metadata ? { metadata: metadata as Prisma.InputJsonValue } : {}),
    },
    request.log,
  );
}

/** What the modules' summaries of a person are read as (#222): this operator, where they act. */
function summaryReader(request: FastifyRequest): SummaryReader {
  const admin = request.adminUser!;
  return { organizationId: admin.organization.id, grants: admin.grants, logger: request.log };
}

export async function getUsers(
  request: FastifyRequest<{
    Querystring: {
      q?: string;
      role?: UserRole;
      status?: UserStatus;
      page?: number;
      pageSize?: number;
    };
  }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(
      await listUsersForAdmin(
        await withLabelFilter(request.query, "users", request.adminUser!.id),
        summaryReader(request),
      ),
    );
}

export async function getUsersExport(
  request: FastifyRequest<{
    Querystring: { q?: string; role?: UserRole; status?: UserStatus } & Record<string, unknown>;
  }>,
  reply: FastifyReply,
) {
  // The list's own filters, parsed the list's own way (F-285): a button must not
  // export a different set from the one on the screen.
  const { csv, rowCount } = await exportUsersCsv(
    await withLabelFilter(request.query, "users", request.adminUser!.id),
  );
  // 🔴 Recorded BEFORE the file is sent (#814).
  //
  // Every write on this controller left an audit row, and so did one read —
  // `GET /admin/users/{id}/sessions`, on the stated principle that "knowing
  // where somebody is signed in should leave a trace". This endpoint returns
  // every account's id, email, name, role, status, address count and join date
  // as a file, and left nothing at all: it was the largest single disclosure of
  // personal data the panel can perform and the only one with no record that it
  // happened. Measured, not read — the audit table held zero rows afterwards.
  //
  // `recordAudit` never throws, so ordering it before the send costs the caller
  // nothing and removes the window where a connection dropped mid-transfer
  // leaves the disclosure unrecorded.
  // Every filter the file was cut by (F-285), not the page or the sort, which an
  // export ignores.
  const filters: Record<string, string | null> = {};
  for (const [key, value] of Object.entries(request.query)) {
    if (["page", "pageSize", "sort"].includes(key)) continue;
    if (typeof value === "string" || typeof value === "number") filters[key] = String(value);
  }
  await recordBulkExport(request, "users", rowCount, filters);
  return reply
    .header("content-type", "text/csv; charset=utf-8")
    .header("content-disposition", 'attachment; filename="users.csv"')
    .code(200)
    .send(csv);
}

export async function postUser(
  request: FastifyRequest<{ Body: CreateUserBody }>,
  reply: FastifyReply,
) {
  const user = await createUserForAdmin(request.body, request.server.config.PUBLIC_APP_URL);
  await auditUser(request, AuditAction.UserCreate, user.id, {
    emailVerified: request.body.emailVerified === true,
  });
  return reply.code(201).send({ user });
}

export async function patchUserEmail(
  request: FastifyRequest<{ Params: { id: string }; Body: ChangeUserEmailBody }>,
  reply: FastifyReply,
) {
  // The audit row is written INSIDE the service (#816): it carries the address
  // being left behind, and this is the last layer that still knows it. One
  // write, not two — a second `auditUser` call here would produce a row per
  // change that disagreed with the first about what happened.
  const user = await changeUserEmailForAdmin(
    request.params.id,
    request.body,
    request.server.config.PUBLIC_APP_URL,
    { id: request.user.userId, log: request.log },
  );
  return reply.code(200).send({ user });
}

export async function patchUserRole(
  request: FastifyRequest<{ Params: { id: string }; Body: ChangeUserRoleBody }>,
  reply: FastifyReply,
) {
  const { user, roleKeys, changed, previousRoleKeys } = await changeUserRoleForAdmin(
    request.params.id,
    request.body,
    request.user.userId,
  );
  // #817: the row said which ROLE COLUMN was written and nothing about the
  // grants, so it could not distinguish "their access was taken away" from
  // "their access was taken away and everything they may do was kept".
  // An unchanged role is not a change (F-293), and the grants it held before are
  // what a reader needs to tell what a change took or gave back.
  if (changed) {
    await auditUser(request, AuditAction.UserRoleChange, request.params.id, {
      role: request.body.role,
      roleKeys,
      previousRoleKeys,
    });
  }
  return reply.code(200).send({ user, roleKeys });
}

export async function getUserById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const user = await readUserForAdmin(request.params.id);
  const [labels, summaries] = await Promise.all([
    labelsVisibleOn(request.adminUser!.id, "users", request.params.id),
    summariesForPerson(user.id, summaryReader(request)),
  ]);
  return reply.code(200).send({ user, labels, summaries });
}

export async function patchUser(
  request: FastifyRequest<{ Params: { id: string }; Body: UpdateProfileBody }>,
  reply: FastifyReply,
) {
  const user = await updateUserForAdmin(request.params.id, request.body, request.user.userId);
  await auditUser(request, AuditAction.UserUpdate, request.params.id);
  return reply.code(200).send({ user });
}

/**
 * `POST /admin/users/:id/phone-override` (#252): a number put in force for a
 * person who lost theirs. The audit row is written inside the service, with
 * the reason; the activity feed shows it.
 */
export async function postUserPhoneOverride(
  request: FastifyRequest<{ Params: { id: string }; Body: { phone: string; reason: string } }>,
  reply: FastifyReply,
) {
  const user = await overridePhoneForAdmin(request.params.id, request.body, request.user.userId, {
    organizationId: request.adminUser!.organization?.id ?? ROOT_ORGANIZATION_ID,
    orgScope: orgScopeFor(request.adminUser!.grants, "users.phone_override.create"),
  });
  return reply.code(200).send({ user });
}

export async function deactivateUser(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const user = await deactivateUserForAdmin(request.params.id, request.user.userId);
  await auditUser(request, AuditAction.UserDeactivate, request.params.id);
  return reply.code(200).send({ user });
}

export async function activateUser(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const user = await activateUserForAdmin(request.params.id, request.user.userId);
  await auditUser(request, AuditAction.UserActivate, request.params.id);
  return reply.code(200).send({ user });
}

export async function getUserAddresses(
  request: FastifyRequest<{ Params: { id: string }; Querystring: PageRequest }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await listUserAddressesForAdmin(request.params.id, request.query));
}

export async function deleteUserAddress(
  request: FastifyRequest<{ Params: { id: string; addressId: string } }>,
  reply: FastifyReply,
) {
  await deleteUserAddressForAdmin(request.params.id, request.params.addressId);
  await auditUser(request, AuditAction.UserAddressDelete, request.params.id, {
    addressId: request.params.addressId,
  });
  return reply.code(204).send();
}

export async function deleteUser(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  await deleteUserForAdmin(request.params.id, request.user.userId);
  await auditUser(request, AuditAction.UserDelete, request.params.id);
  return reply.code(204).send();
}

/**
 * `POST /admin/users/:id/absorb` (M81 T81.12): the account in the path absorbs
 * another. The audit entry is written inside the merge, with both ids, the
 * operator and the reason, so there is none to add here.
 */
export async function absorbUser(
  request: FastifyRequest<{
    Params: { id: string };
    Body: { fromUserId: string; reason: string; dryRun?: boolean };
  }>,
  reply: FastifyReply,
) {
  const result = await absorbAccountForOperator(
    request.user.userId,
    request.params.id,
    request.body,
    request.log,
  );
  return reply.code(200).send({ ...result, dryRun: request.body.dryRun === true });
}
