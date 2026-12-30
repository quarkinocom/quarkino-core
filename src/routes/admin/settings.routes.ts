import type { FastifyInstance } from "fastify";
import {
  deleteSettingHandler,
  deleteSettingOverride,
  getSetting,
  getSettings,
  patchSetting,
  postSetting,
} from "../../controllers/settings/settings-admin.controller.js";
import {
  createSettingBodySchema,
  keyParamsSchema,
  listSettingsQuerySchema,
  settingListResponseSchema,
  settingResponseSchema,
  updateSettingBodySchema,
} from "../../models/settings/setting.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type {
  CreateSettingBody,
  UpdateSettingBody,
} from "../../services/settings/settings.service.js";
import type { PageRequest } from "../../utils/pagination.js";

/**
 * Admin settings — a dynamic, form-builder-style registry of typed setting
 * fields. Admins create/edit/delete fields and set their values; every route is
 * admin-guarded. The public subset is exposed by GET /settings (T4.9).
 */
export default function adminSettingsRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_list = fastify.requirePermission("settings.list", "settings.list");
  const can_create = fastify.requirePermission("settings.create", "settings.create");
  const can_view = fastify.requirePermission("settings.view", "settings.view");
  const can_edit = fastify.requirePermission("settings.edit", "settings.edit");
  const can_destroy = fastify.requirePermission("settings.destroy", "settings.destroy");

  fastify.get<{ Querystring: { group?: string } & PageRequest }>(
    "/",
    {
      onRequest: can_list,
      schema: {
        tags: ["admin-settings"],
        summary: "List settings (optionally filtered by group, paginated)",
        operationId: "listSettings",
        security: [{ cookieAuth: [] }],
        querystring: listSettingsQuerySchema,
        response: { 200: settingListResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    getSettings,
  );

  fastify.post<{ Body: CreateSettingBody }>(
    "/",
    {
      onRequest: can_create,
      schema: {
        tags: ["admin-settings"],
        summary: "Create a typed setting field",
        operationId: "createSetting",
        "x-instance-only": "root",
        description:
          "`key` must be unique. The `value` (if given) is validated against `type`; an IMAGE " +
          "value must be the id of an existing IMAGE asset.",
        security: [{ cookieAuth: [] }],
        body: createSettingBodySchema,
        response: {
          201: settingResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postSetting,
  );

  fastify.get<{ Params: { key: string } }>(
    "/:key",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-settings"],
        summary: "Get a setting",
        operationId: "getSetting",
        security: [{ cookieAuth: [] }],
        params: keyParamsSchema,
        response: { 200: settingResponseSchema, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    getSetting,
  );

  fastify.patch<{ Params: { key: string }; Body: UpdateSettingBody }>(
    "/:key",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-settings"],
        summary: "Update a setting (meta and/or value; value re-validated by type)",
        operationId: "updateSetting",
        description:
          "Inside an organisation this writes its own answer, and `value` is all it may send: any " +
          "other field is 403 `settings.only_the_instance_may_define_settings`, and a setting it " +
          "may not answer for itself is 403 `settings.this_setting_belongs_to_the_instance`.",
        security: [{ cookieAuth: [] }],
        params: keyParamsSchema,
        body: updateSettingBodySchema,
        response: {
          200: settingResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    patchSetting,
  );

  fastify.delete<{ Params: { key: string } }>(
    "/:key",
    {
      onRequest: can_destroy,
      schema: {
        tags: ["admin-settings"],
        summary: "Delete a setting",
        operationId: "deleteSetting",
        "x-instance-only": "root",
        security: [{ cookieAuth: [] }],
        params: keyParamsSchema,
        response: { 204: { type: "null" }, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    deleteSettingHandler,
  );

  fastify.delete<{ Params: { key: string } }>(
    "/:key/override",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-settings"],
        summary: "Drop this organization's override, falling back to the instance's value",
        operationId: "deleteSettingOverride",
        description:
          "Only meaningful while acting inside an organization (`X-Organization`). Its own act " +
          "rather than writing the instance's current value back: only one of those keeps " +
          "following the instance when the instance changes its mind.",
        security: [{ cookieAuth: [] }],
        params: keyParamsSchema,
        response: {
          200: settingResponseSchema,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    deleteSettingOverride,
  );
}
