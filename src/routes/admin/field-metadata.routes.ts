import type { FastifyInstance } from "fastify";
import {
  getOptionSources,
  getProfileFieldMetadata,
  getSettingFieldMetadata,
} from "../../controllers/fields/metadata.controller.js";
import {
  metadataKeyParamsSchema,
  metadataResponses,
  optionSourceListSchema,
} from "../../models/fields/metadata.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * What a resource's fields ARE, in one shape (M35 T35.3a).
 *
 * Five routes rather than one `/{surface}/{resource}`, and the reason is
 * authorisation. A single route would have to pick its permission out of a path
 * parameter, inside the handler — invisible to the boot guard that checks every
 * declared permission exists, and exactly the kind of gate that is wrong once
 * and nobody notices. Each surface's metadata is gated by that surface's own
 * READ permission, statically, where the guard can see it.
 *
 * The shape is identical across all five (AC1). Only the address and the gate
 * differ, which is what "per resource" means.
 *
 * The kernel's two are here. Content's (`/content/:key`, `/spec/:key`) and
 * engagement's (`/form/:key`) are mounted at the same prefix by their modules
 * since M76 T76.2 (#1288), so a surface is served where its module runs.
 */
export default function adminFieldMetadataRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  fastify.get<{ Params: { key: string } }>(
    "/setting/:key",
    {
      onRequest: fastify.requirePermission("settings.view", "settings.view"),
      schema: {
        tags: ["admin-field-metadata"],
        summary: "Field metadata for a settings group",
        operationId: "getSettingsGroupFieldMetadata",
        description:
          "`readOnly` reports the acting organisation's view: a key the instance keeps to itself " +
          "(#153) is readable and not writable, and the write path already refuses it.",
        security: [{ cookieAuth: [] }],
        params: metadataKeyParamsSchema,
        response: metadataResponses,
      },
    },
    getSettingFieldMetadata,
  );

  fastify.get(
    "/profile",
    {
      onRequest: fastify.requirePermission("profile_fields.view", "profile_fields.view"),
      schema: {
        tags: ["admin-field-metadata"],
        summary: "Field metadata for profile fields",
        operationId: "getProfileFieldMetadata",
        security: [{ cookieAuth: [] }],
        response: metadataResponses,
      },
    },
    getProfileFieldMetadata,
  );

  fastify.get(
    "/option-sources",
    {
      schema: {
        tags: ["admin-field-metadata"],
        summary: "The lists a choice field may take its options from",
        operationId: "listFieldOptionSources",
        description:
          "Every source an enabled module offers for a choice field's `config.optionsFrom`, " +
          "with `labelKey` for its name. A source of a module that is off is not listed, and a " +
          "field naming it offers no options. Any signed-in operator may read it: it holds " +
          "names, not data. Never paginated: the list is the code's.",
        security: [{ cookieAuth: [] }],
        response: { 200: optionSourceListSchema, 401: errorRef, 403: errorRef },
      },
    },
    getOptionSources,
  );
}
