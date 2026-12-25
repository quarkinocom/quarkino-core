import type { FastifyInstance } from "fastify";
import {
  deleteDepartmentById,
  deleteDepartmentMember,
  getDepartmentById,
  getDepartmentMembers,
  getDepartments,
  patchDepartment,
  patchDepartmentMember,
  postDepartment,
  postDepartmentMember,
} from "../../controllers/department/department.controller.js";
import {
  addDepartmentMemberBodySchema,
  createDepartmentBodySchema,
  departmentIdParamsSchema,
  departmentListQuerySchema,
  departmentListResponseSchema,
  departmentMemberListQuerySchema,
  departmentMemberListResponseSchema,
  departmentMemberParamsSchema,
  departmentMemberResponseSchema,
  departmentResponseSchema,
  updateDepartmentBodySchema,
  updateDepartmentMemberBodySchema,
} from "../../models/department/department.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type {
  CreateDepartmentInput,
  UpdateDepartmentInput,
} from "../../services/department/department.service.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import type { PageRequest } from "../../utils/pagination.js";

const tag = "admin-departments";
const sec = [{ cookieAuth: [] }];
const STABILITY = "experimental";

const ORG_NOTE =
  " Acts in the organisation `X-Organization` names; a department of another organisation is a 404.";

/**
 * An organisation's departments and who is on them (#181, D-011 §2).
 *
 * Behind the `departments` resource, which `departments:manage` grants: the
 * super-admin and the developer hold it out of the box, and no operational
 * role does, because moving a person between teams moves what they can see.
 */
export default function adminDepartmentRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  fastify.get<{ Querystring: ListQueryInput }>(
    "/",
    {
      onRequest: fastify.requirePermission("departments.list", "GET /admin/departments"),
      schema: {
        tags: [tag],
        summary: "List the organisation's departments (paginated)",
        operationId: "listDepartments",
        description:
          "The acting organisation's teams, by `sortOrder` then `key`. `isActive` narrows to " +
          "active or deactivated ones; `q` searches the key." +
          ORG_NOTE,
        "x-stability": STABILITY,
        security: sec,
        querystring: departmentListQuerySchema,
        response: {
          200: departmentListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    getDepartments,
  );

  fastify.post<{ Body: CreateDepartmentInput }>(
    "/",
    {
      onRequest: fastify.requirePermission("departments.create", "POST /admin/departments"),
      schema: {
        tags: [tag],
        summary: "Create a department",
        operationId: "createDepartment",
        description:
          "A key unique within the organisation (409 `department.key_taken`), lower snake case, " +
          "and a name in at least one language." +
          ORG_NOTE,
        "x-stability": STABILITY,
        security: sec,
        body: createDepartmentBodySchema,
        response: {
          201: departmentResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          409: errorRef,
        },
      },
    },
    postDepartment,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: fastify.requirePermission("departments.view", "GET /admin/departments/:id"),
      schema: {
        tags: [tag],
        summary: "Read a department",
        operationId: "getDepartment",
        description: "One of the acting organisation's teams." + ORG_NOTE,
        "x-stability": STABILITY,
        security: sec,
        params: departmentIdParamsSchema,
        response: {
          200: departmentResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getDepartmentById,
  );

  fastify.patch<{ Params: { id: string }; Body: UpdateDepartmentInput }>(
    "/:id",
    {
      onRequest: fastify.requirePermission("departments.edit", "PATCH /admin/departments/:id"),
      schema: {
        tags: [tag],
        summary: "Change a department",
        operationId: "updateDepartment",
        description:
          "Rename, re-key (409 `department.key_taken`), reorder, or deactivate it. A " +
          "deactivated department keeps its members and everything that refers to it. " +
          "Deactivating one that still holds open work (a helpdesk conversation routed to it) is " +
          "409 `department.has_open_work`, naming how many, unless `reassignTo` names another " +
          "active department of the organisation: the open work then moves there in the same " +
          "write, kept by its owner where they are on that team and otherwise in its queue. " +
          "`reassignTo` without a deactivation, or naming this department or one that is not an " +
          "active one of the organisation, is 422 `department.reassign_target_invalid`." +
          ORG_NOTE,
        "x-stability": STABILITY,
        security: sec,
        params: departmentIdParamsSchema,
        body: updateDepartmentBodySchema,
        response: {
          200: departmentResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    patchDepartment,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: fastify.requirePermission("departments.destroy", "DELETE /admin/departments/:id"),
      schema: {
        tags: [tag],
        summary: "Delete a department",
        operationId: "deleteDepartment",
        description:
          "Refused while any record still refers to it (409 `department.in_use`, naming how " +
          "many): move those records first, or deactivate the department instead. Its member " +
          "rows go with it." +
          ORG_NOTE,
        "x-stability": STABILITY,
        security: sec,
        params: departmentIdParamsSchema,
        response: {
          204: { type: "null", description: "Deleted." },
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    deleteDepartmentById,
  );

  fastify.get<{ Params: { id: string }; Querystring: PageRequest }>(
    "/:id/members",
    {
      onRequest: fastify.requirePermission(
        "departments.view",
        "GET /admin/departments/:id/members",
      ),
      schema: {
        tags: [tag],
        summary: "List a department's members (paginated)",
        operationId: "listDepartmentMembers",
        description:
          "Leads first, then by when they joined. `inForce` is false for a member whose " +
          "membership of the organisation is suspended or expired: the row is kept and counts " +
          "again when the membership does." +
          ORG_NOTE,
        "x-stability": STABILITY,
        security: sec,
        params: departmentIdParamsSchema,
        querystring: departmentMemberListQuerySchema,
        response: {
          200: departmentMemberListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getDepartmentMembers,
  );

  fastify.post<{ Params: { id: string }; Body: { userId: string; isLead?: boolean } }>(
    "/:id/members",
    {
      onRequest: fastify.requirePermission(
        "departments.edit",
        "POST /admin/departments/:id/members",
      ),
      schema: {
        tags: [tag],
        summary: "Add a person to a department",
        operationId: "addDepartmentMember",
        description:
          "The person must hold an ACTIVE membership of the organisation (422 " +
          "`department.member_not_in_organization`, on `userId`). Twice is 409 " +
          "`department.already_a_member`." +
          ORG_NOTE,
        "x-stability": STABILITY,
        security: sec,
        params: departmentIdParamsSchema,
        body: addDepartmentMemberBodySchema,
        response: {
          201: departmentMemberResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postDepartmentMember,
  );

  fastify.patch<{ Params: { id: string; userId: string }; Body: { isLead: boolean } }>(
    "/:id/members/:userId",
    {
      onRequest: fastify.requirePermission(
        "departments.edit",
        "PATCH /admin/departments/:id/members/:userId",
      ),
      schema: {
        tags: [tag],
        summary: "Make a member the department's lead, or not",
        operationId: "updateDepartmentMember",
        description: "Sets `isLead`." + ORG_NOTE,
        "x-stability": STABILITY,
        security: sec,
        params: departmentMemberParamsSchema,
        body: updateDepartmentMemberBodySchema,
        response: {
          200: departmentMemberResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    patchDepartmentMember,
  );

  fastify.delete<{ Params: { id: string; userId: string } }>(
    "/:id/members/:userId",
    {
      onRequest: fastify.requirePermission(
        "departments.edit",
        "DELETE /admin/departments/:id/members/:userId",
      ),
      schema: {
        tags: [tag],
        summary: "Take a person off a department",
        operationId: "removeDepartmentMember",
        description:
          "Removes their place on the team; their membership of the organisation is untouched." +
          ORG_NOTE,
        "x-stability": STABILITY,
        security: sec,
        params: departmentMemberParamsSchema,
        response: {
          204: { type: "null", description: "Removed." },
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    deleteDepartmentMember,
  );
}
