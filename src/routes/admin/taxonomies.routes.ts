import { instanceOnly } from "../../plugins/instance-guard.js";
import { VOCABULARIES_ARE_THE_INSTANCES } from "../../services/taxonomy/taxonomy-admin.service.js";
import type { FastifyInstance } from "fastify";
import { withLabelsOnDetail } from "../../models/labels/label.schemas.js";
import {
  deleteTaxonomyHandler,
  deleteTermHandler,
  getTaxonomies,
  getTaxonomy,
  patchReorderTerms,
  patchTaxonomy,
  patchTerm,
  postTaxonomy,
  postTerm,
  putTermTranslation,
} from "../../controllers/taxonomy/admin-taxonomy.controller.js";
import {
  createTaxonomyBodySchema,
  createTermBodySchema,
  idParamsSchema,
  reorderTermsBodySchema,
  taxonomyDetailResponseSchema,
  taxonomyListResponseSchema,
  taxonomyResponseSchema,
  termParamsSchema,
  termResponseSchema,
  updateTaxonomyBodySchema,
  updateTermBodySchema,
} from "../../models/taxonomy/taxonomy.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { PageRequest } from "../../utils/pagination.js";
import { taxonomyListQuerySchema } from "../../models/taxonomy/taxonomy.schemas.js";

interface TaxonomyBody {
  key?: string;
  name?: string;
  description?: string | null;
  hierarchical?: boolean;
  contentTypeKeys?: string[];
  isActive?: boolean;
  pathPattern?: string | null;
}
interface TermBody {
  parentId?: string | null;
  name?: string;
  slug?: string;
  description?: string | null;
  iconSlug?: string | null;
  imageAssetId?: string | null;
  specFormId?: string | null;
  metadata?: Record<string, unknown>;
  isActive?: boolean;
}
type Id = { id: string };
type TermId = { id: string; termId: string };

/**
 * Admin taxonomy management — the vocabularies themselves (blog categories,
 * tags, product categories, …). Every route is guarded by `taxonomy:manage`; a
 * duplicate key → 409, an unknown `contentTypeKeys` entry → 400. Term (tree)
 * management lives in the sibling `:id/terms` router. All mutations are audited;
 * taxonomy edits emit no notification (internal editorial action).
 */
export default function adminTaxonomyRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_list = fastify.requirePermission("taxonomy.list", "taxonomy.list");
  const can_view = fastify.requirePermission("taxonomy.view", "taxonomy.view");
  const can_create = fastify.requirePermission("taxonomy.create", "taxonomy.create");
  const can_edit = fastify.requirePermission("taxonomy.edit", "taxonomy.edit");
  const can_destroy = fastify.requirePermission("taxonomy.destroy", "taxonomy.destroy");

  const tag = "admin-taxonomies";
  const sec = [{ cookieAuth: [] }];

  fastify.get<{ Querystring: PageRequest }>(
    "/",
    {
      onRequest: can_list,
      schema: {
        tags: [tag],
        summary: "List taxonomies (paginated)",
        operationId: "listTaxonomies",
        querystring: taxonomyListQuerySchema,
        security: sec,
        response: { 200: taxonomyListResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    getTaxonomies,
  );

  fastify.get<{ Params: Id }>(
    "/:id",
    {
      onRequest: can_view,
      schema: {
        tags: [tag],
        summary: "Get a taxonomy with its assembled term tree",
        operationId: "getTaxonomy",
        security: sec,
        params: idParamsSchema,
        response: {
          200: withLabelsOnDetail(taxonomyDetailResponseSchema),
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getTaxonomy,
  );

  fastify.post<{ Body: TaxonomyBody & { key: string; name: string } }>(
    "/",
    {
      onRequest: [can_create, instanceOnly("taxonomy.create", VOCABULARIES_ARE_THE_INSTANCES)],
      schema: {
        tags: [tag],
        summary: "Create a taxonomy (vocabulary)",
        operationId: "createTaxonomy",
        security: sec,
        body: createTaxonomyBodySchema,
        response: {
          201: taxonomyResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postTaxonomy,
  );

  fastify.patch<{ Params: Id; Body: TaxonomyBody & { redirectOldAddresses?: boolean } }>(
    "/:id",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Update a taxonomy",
        operationId: "updateTaxonomy",
        "x-instance-only": "all_orgs",
        security: sec,
        params: idParamsSchema,
        body: updateTaxonomyBodySchema,
        response: {
          200: taxonomyResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    patchTaxonomy,
  );

  fastify.delete<{ Params: Id }>(
    "/:id",
    {
      onRequest: can_destroy,
      schema: {
        tags: [tag],
        summary: "Delete a taxonomy (cascades its terms + assignments)",
        operationId: "deleteTaxonomy",
        "x-instance-only": "all_orgs",
        security: sec,
        params: idParamsSchema,
        response: {
          204: { type: "null" },
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    deleteTaxonomyHandler,
  );

  // --- terms ---------------------------------------------------------------

  fastify.patch<{ Params: Id; Body: { parentId?: string | null; orderedTermIds: string[] } }>(
    "/:id/terms/reorder",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Reorder terms under a parent (or root)",
        operationId: "reorderTaxonomyTerms",
        "x-instance-only": "all_orgs",
        security: sec,
        params: idParamsSchema,
        body: reorderTermsBodySchema,
        response: {
          200: taxonomyDetailResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    patchReorderTerms,
  );

  fastify.post<{ Params: Id; Body: TermBody & { name: string; slug: string } }>(
    "/:id/terms",
    {
      onRequest: can_create,
      schema: {
        tags: [tag],
        summary: "Create a term (optionally under a parent)",
        operationId: "createTaxonomyTerm",
        "x-instance-only": "all_orgs",
        security: sec,
        params: idParamsSchema,
        body: createTermBodySchema,
        response: {
          201: termResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    postTerm,
  );

  fastify.patch<{ Params: TermId; Body: TermBody }>(
    "/:id/terms/:termId",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Update a term (name, slug, image, metadata, disable)",
        operationId: "updateTaxonomyTerm",
        "x-instance-only": "all_orgs",
        security: sec,
        params: termParamsSchema,
        body: updateTermBodySchema,
        response: {
          200: termResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    patchTerm,
  );

  fastify.delete<{ Params: TermId }>(
    "/:id/terms/:termId",
    {
      onRequest: can_destroy,
      schema: {
        tags: [tag],
        summary: "Delete a term (cascades its subtree + assignments)",
        operationId: "deleteTaxonomyTerm",
        "x-instance-only": "all_orgs",
        security: sec,
        params: termParamsSchema,
        response: { 204: { type: "null" }, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    deleteTermHandler,
  );

  // Translate a term's name/description for a locale (M28 T28.6).
  fastify.put<{
    Params: { id: string; termId: string; locale: string };
    Body: { name?: string; description?: string };
  }>(
    "/:id/terms/:termId/translations/:locale",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Set a term's name/description translation for a locale",
        operationId: "setTaxonomyTermTranslation",
        "x-instance-only": "all_orgs",
        security: sec,
        params: {
          type: "object",
          required: ["id", "termId", "locale"],
          properties: {
            id: { type: "string", minLength: 1 },
            termId: { type: "string", minLength: 1 },
            locale: { type: "string", minLength: 2, maxLength: 10 },
          },
        },
        body: {
          type: "object",
          additionalProperties: false,
          properties: {
            name: { type: "string", minLength: 1 },
            description: { type: "string" },
          },
        },
        response: {
          200: termResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    putTermTranslation,
  );
}
