import { instanceOnly } from "../../plugins/instance-guard.js";
import { SPEC_FORMS_ARE_THE_INSTANCES } from "../../services/spec/spec-admin.service.js";
import type { FastifyInstance } from "fastify";
import { withLabelsOnDetail } from "../../models/labels/label.schemas.js";
import {
  deleteSpecFormHandler,
  deleteSpecGroupHandler,
  deleteSpecKeyHandler,
  getSpecForm,
  getSpecForms,
  patchReorderSpecGroups,
  patchReorderSpecKeys,
  patchSpecForm,
  patchSpecGroup,
  patchSpecKey,
  postSpecForm,
  postSpecGroup,
  postSpecKey,
  putSpecFormTranslation,
  putSpecGroupTranslation,
  putSpecKeyTranslation,
} from "../../controllers/spec/admin-spec.controller.js";
import {
  createFormBodySchema,
  createGroupBodySchema,
  createKeyBodySchema,
  groupParamsSchema,
  idParamsSchema,
  keyParamsSchema,
  reorderBodySchema,
  specFormAdminDetailResponseSchema,
  specFormDetailResponseSchema,
  specFormListResponseSchema,
  specFormResponseSchema,
  specGroupResponseSchema,
  specKeyResponseSchema,
  updateFormBodySchema,
  updateGroupBodySchema,
  updateKeyBodySchema,
} from "../../models/spec/spec.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { PageRequest } from "../../utils/pagination.js";
import { specFormListQuerySchema } from "../../models/spec/spec.schemas.js";

interface FormBody {
  key?: string;
  name?: string;
  description?: string | null;
  isActive?: boolean;
}
interface GroupBody {
  name?: string;
  description?: string | null;
  isActive?: boolean;
}
interface KeyBody {
  key?: string;
  label?: string;
  type?: "TEXT" | "TEXTAREA" | "BOOLEAN" | "NUMBER" | "SELECT" | "MULTISELECT";
  unit?: string | null;
  options?: string[];
  config?: Record<string, unknown>;
  isActive?: boolean;
}
type Id = { id: string };
type GroupId = { id: string; groupId: string };
type KeyId = { id: string; groupId: string; keyId: string };
type Reorder = { orderedIds: string[] };
type FormLocale = { id: string; locale: string };
type GroupLocale = { id: string; groupId: string; locale: string };
type KeyLocale = { id: string; groupId: string; keyId: string; locale: string };
type FormTransBody = { name?: string; description?: string };
type GroupTransBody = { name?: string; description?: string };
type KeyTransBody = { label?: string; unit?: string; options?: Record<string, string> };

const localeProp = { type: "string", minLength: 2, maxLength: 10 } as const;
const idProp = { type: "string", minLength: 1 } as const;
// Reusable text/label-map schemas for the translate endpoints (M28 T28.7).
const nameDescTransSchema = {
  type: "object",
  additionalProperties: false,
  properties: { name: { type: "string", minLength: 1 }, description: { type: "string" } },
} as const;

/**
 * Admin spec-template management (M15): SpecForm → SpecGroup → SpecKey CRUD and
 * reorder. Every route is guarded by `specs:manage`; a duplicate form key → 409,
 * a foreign group/key → 404, a bad reorder id → 400. All mutations are audited;
 * spec-template edits emit no notification (internal editorial action).
 */
export default function adminSpecRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_list = fastify.requirePermission("specs.list", "specs.list");
  const can_view = fastify.requirePermission("specs.view", "specs.view");
  const can_create = fastify.requirePermission("specs.create", "specs.create");
  const can_edit = fastify.requirePermission("specs.edit", "specs.edit");
  const can_destroy = fastify.requirePermission("specs.destroy", "specs.destroy");

  const tag = "admin-specs";
  const sec = [{ cookieAuth: [] }];

  // --- forms ---------------------------------------------------------------

  fastify.get<{ Querystring: PageRequest }>(
    "/",
    {
      onRequest: can_list,
      schema: {
        tags: [tag],
        summary: "List spec forms (paginated)",
        operationId: "listSpecForms",
        querystring: specFormListQuerySchema,
        security: sec,
        response: { 200: specFormListResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    getSpecForms,
  );

  fastify.get<{ Params: Id }>(
    "/:id",
    {
      onRequest: can_view,
      schema: {
        tags: [tag],
        summary: "Get a spec form with its assembled group→key tree",
        operationId: "getSpecForm",
        security: sec,
        params: idParamsSchema,
        response: {
          200: withLabelsOnDetail(specFormAdminDetailResponseSchema),
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getSpecForm,
  );

  fastify.post<{ Body: FormBody & { key: string; name: string } }>(
    "/",
    {
      onRequest: [can_create, instanceOnly("specs.create", SPEC_FORMS_ARE_THE_INSTANCES)],
      schema: {
        tags: [tag],
        summary: "Create a spec form",
        operationId: "createSpecForm",
        security: sec,
        body: createFormBodySchema,
        response: {
          201: specFormResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          409: errorRef,
        },
      },
    },
    postSpecForm,
  );

  fastify.patch<{ Params: Id; Body: FormBody }>(
    "/:id",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Update a spec form",
        operationId: "updateSpecForm",
        "x-instance-only": "all_orgs",
        security: sec,
        params: idParamsSchema,
        body: updateFormBodySchema,
        response: {
          200: specFormResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    patchSpecForm,
  );

  fastify.delete<{ Params: Id }>(
    "/:id",
    {
      onRequest: can_destroy,
      schema: {
        tags: [tag],
        summary: "Delete a spec form (cascades groups/keys/values)",
        operationId: "deleteSpecForm",
        "x-instance-only": "all_orgs",
        security: sec,
        params: idParamsSchema,
        response: { 204: { type: "null" }, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    deleteSpecFormHandler,
  );

  // --- groups --------------------------------------------------------------

  fastify.patch<{ Params: Id; Body: Reorder }>(
    "/:id/groups/reorder",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Reorder a form's groups",
        operationId: "reorderSpecFormGroups",
        "x-instance-only": "all_orgs",
        security: sec,
        params: idParamsSchema,
        body: reorderBodySchema,
        response: {
          200: specFormDetailResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    patchReorderSpecGroups,
  );

  fastify.post<{ Params: Id; Body: GroupBody & { name: string } }>(
    "/:id/groups",
    {
      onRequest: can_create,
      schema: {
        tags: [tag],
        summary: "Add a group to a form",
        operationId: "addSpecFormGroup",
        "x-instance-only": "all_orgs",
        security: sec,
        params: idParamsSchema,
        body: createGroupBodySchema,
        response: {
          201: specGroupResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    postSpecGroup,
  );

  fastify.patch<{ Params: GroupId; Body: GroupBody }>(
    "/:id/groups/:groupId",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Update a group",
        operationId: "updateSpecFormGroup",
        "x-instance-only": "all_orgs",
        security: sec,
        params: groupParamsSchema,
        body: updateGroupBodySchema,
        response: {
          200: specGroupResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    patchSpecGroup,
  );

  fastify.delete<{ Params: GroupId }>(
    "/:id/groups/:groupId",
    {
      onRequest: can_destroy,
      schema: {
        tags: [tag],
        summary: "Delete a group (cascades its keys/values)",
        operationId: "deleteSpecFormGroup",
        "x-instance-only": "all_orgs",
        security: sec,
        params: groupParamsSchema,
        response: { 204: { type: "null" }, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    deleteSpecGroupHandler,
  );

  // --- keys ----------------------------------------------------------------

  fastify.patch<{ Params: GroupId; Body: Reorder }>(
    "/:id/groups/:groupId/keys/reorder",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Reorder a group's keys",
        operationId: "reorderSpecFormKeys",
        "x-instance-only": "all_orgs",
        security: sec,
        params: groupParamsSchema,
        body: reorderBodySchema,
        response: {
          200: specGroupResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    patchReorderSpecKeys,
  );

  fastify.post<{ Params: GroupId; Body: KeyBody & { key: string; label: string } }>(
    "/:id/groups/:groupId/keys",
    {
      onRequest: can_create,
      schema: {
        tags: [tag],
        summary: "Add a typed key to a group",
        operationId: "addSpecFormKey",
        "x-instance-only": "all_orgs",
        security: sec,
        params: groupParamsSchema,
        body: createKeyBodySchema,
        response: {
          201: specKeyResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postSpecKey,
  );

  fastify.patch<{ Params: KeyId; Body: KeyBody }>(
    "/:id/groups/:groupId/keys/:keyId",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Update a key (label, unit, options, config, active)",
        operationId: "updateSpecFormKey",
        "x-instance-only": "all_orgs",
        security: sec,
        params: keyParamsSchema,
        body: updateKeyBodySchema,
        response: {
          200: specKeyResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    patchSpecKey,
  );

  fastify.delete<{ Params: KeyId }>(
    "/:id/groups/:groupId/keys/:keyId",
    {
      onRequest: can_destroy,
      schema: {
        tags: [tag],
        summary: "Delete a key (cascades its values)",
        operationId: "deleteSpecFormKey",
        "x-instance-only": "all_orgs",
        security: sec,
        params: keyParamsSchema,
        response: { 204: { type: "null" }, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    deleteSpecKeyHandler,
  );

  // --- translations (M28 T28.7) --------------------------------------------
  // Localize a spec template's group names, key labels/units, and SELECT option
  // labels. Option labels may only relabel existing option values — a value the
  // key does not offer is 400, from the service's own `BadRequestError`, with
  // the value named and no `details.fields`. An unknown or disabled locale is
  // 422, from `assertEnabledLocale`, with `details.fields.locale`. Reads
  // localize immediately.
  //
  // 🔴 The 400 was written here as a 422 (#921). Both statuses are declared on
  // these routes and both are reachable, so nothing failed and nothing could:
  // they answer two different conditions, and a comment claiming one for the
  // other is a second source of truth sitting directly above the code it
  // describes. `spec-groups-and-keys.test.ts` S5/S7 has always asserted the pair.
  //
  // Whether a parity failure SHOULD be a 400 is a live question and not this
  // task's: `admin-translate.service.ts` answers the same condition 422 with
  // `details.fields`, and reconciling them is §6.3's rule, applied in W7.14.

  fastify.put<{ Params: FormLocale; Body: FormTransBody }>(
    "/:id/translations/:locale",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Translate a spec form's name/description for a locale",
        operationId: "setSpecFormTranslation",
        "x-instance-only": "all_orgs",
        security: sec,
        params: {
          type: "object",
          required: ["id", "locale"],
          properties: { id: idProp, locale: localeProp },
        },
        body: nameDescTransSchema,
        response: {
          200: specFormResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    putSpecFormTranslation,
  );

  fastify.put<{ Params: GroupLocale; Body: GroupTransBody }>(
    "/:id/groups/:groupId/translations/:locale",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Translate a spec group's name/description for a locale",
        operationId: "setSpecFormGroupTranslation",
        "x-instance-only": "all_orgs",
        security: sec,
        params: {
          type: "object",
          required: ["id", "groupId", "locale"],
          properties: { id: idProp, groupId: idProp, locale: localeProp },
        },
        body: nameDescTransSchema,
        response: {
          200: specGroupResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    putSpecGroupTranslation,
  );

  fastify.put<{ Params: KeyLocale; Body: KeyTransBody }>(
    "/:id/groups/:groupId/keys/:keyId/translations/:locale",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Translate a spec key's label/unit + option labels for a locale",
        operationId: "setSpecFormKeyTranslation",
        "x-instance-only": "all_orgs",
        security: sec,
        params: {
          type: "object",
          required: ["id", "groupId", "keyId", "locale"],
          properties: { id: idProp, groupId: idProp, keyId: idProp, locale: localeProp },
        },
        body: {
          type: "object",
          additionalProperties: false,
          properties: {
            label: { type: "string", minLength: 1 },
            unit: { type: "string" },
            // value → localized label (parity to the key's options enforced server-side).
            options: { type: "object", additionalProperties: { type: "string" } },
          },
        },
        response: {
          200: specKeyResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    putSpecKeyTranslation,
  );
}
