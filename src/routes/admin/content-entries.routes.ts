import type { FastifyInstance } from "fastify";
import { withLabelsOnDetail } from "../../models/labels/label.schemas.js";
import {
  deleteEntryById,
  deleteEntryTranslationLink,
  getEntries,
  getEntryById,
  getEntryEffective,
  getEntrySpecs,
  getEntryTranslations,
  getEntryVersion,
  getEntryCoverageReport,
  getEntryTranslationJob,
  getEntryVersions,
  patchEntry,
  patchEntrySchedule,
  postEntry,
  postEntryDuplicate,
  postEntryTranslateRequest,
  postEntryTranslation,
  postEntryTranslationLink,
  postPreviewToken,
  postPreviewTokenRevoke,
  postPublishEntry,
  postRestoreEntry,
  postRollbackEntry,
  postUnpublishEntry,
  postPinEntry,
  deletePinEntry,
  putEntryParent,
  getAdminEntryFilters,
  putEntrySpecs,
  getEntryTerms,
  putEntryTerms,
} from "../../controllers/content/content-entry-admin.controller.js";
import {
  listVersionsQuerySchema,
  versionDetailResponseSchema,
  versionListResponseSchema,
  versionParamsSchema,
} from "../../models/content/entry-version.schemas.js";
import {
  entrySpecViewResponseSchema,
  putEntrySpecBodySchema,
} from "../../models/spec/spec.schemas.js";
import type { PutEntrySpecBody } from "../../services/spec/entry-spec.service.js";
import {
  authoredDataSchema,
  createEntryBodySchema,
  createTranslationBodySchema,
  duplicateEntryBodySchema,
  duplicateEntryResponseSchema,
  entryCoverageResponseSchema,
  requestTranslationBodySchema,
  translationJobResponseSchema,
  entryIdParamsSchema,
  entryListResponseSchema,
  entryResponseSchema,
  pinResultSchema,
  linkTranslationBodySchema,
  listEntriesQuerySchema,
  restoreEntryResponseSchema,
  translationGroupResponseSchema,
  updateEntryBodySchema,
} from "../../models/content/content-entry.schemas.js";
import { entryTermsResponseSchema } from "../../models/taxonomy/taxonomy.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import { requireFeature } from "../../plugins/require-feature.js";
import { adminFilterDiscoverySchema } from "../../models/content/content-public.schemas.js";
import type {
  CreateEntryBody,
  ListEntriesQuery,
  UpdateEntryBody,
} from "../../models/content/content-entry.types.js";
import type { DuplicateEntryInput } from "../../services/content/entry-duplicate.service.js";

/**
 * Admin authoring for content entries. Every route is admin-guarded. `data` is
 * validated against the entry's content type on create/update; the author is
 * taken from the verified admin, never the payload.
 */
export default function adminContentEntryRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_list = fastify.requirePermission("content.*.list", "content.*.list");
  const can_create = fastify.requirePermission("content.*.create", "content.*.create");
  const can_view = fastify.requirePermission("content.*.view", "content.*.view");
  const can_edit = fastify.requirePermission("content.*.edit", "content.*.edit");
  const can_destroy = fastify.requirePermission("content.*.destroy", "content.*.destroy");
  const can_publish = fastify.requirePermission("content.*.publish", "content.*.publish");

  fastify.get<{ Querystring: ListEntriesQuery }>(
    "/",
    {
      onRequest: can_list,
      // #560 — naming somebody other than yourself in `?createdBy=` needs the
      // supervisory permission. A preHandler, so it reads the validated query.
      preHandler: fastify.requireSupervisionToNameAnother("GET /admin/entries"),
      config: {
        listCounts: {
          drafts: { status: "DRAFT" },
          published: { status: "PUBLISHED" },
          toPublish: { schedule: "publish" },
          toUnpublish: { schedule: "unpublish" },
        },
      },
      schema: {
        tags: ["admin-content"],
        summary: "List content entries (filter by type/status/author, search, paginate)",
        operationId: "listEntries",
        security: [{ cookieAuth: [] }],
        querystring: listEntriesQuerySchema,
        response: { 200: entryListResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    getEntries,
  );

  fastify.post<{ Body: CreateEntryBody }>(
    "/",
    {
      onRequest: can_create,
      schema: {
        tags: ["admin-content"],
        summary: "Create a content entry (DRAFT)",
        operationId: "createEntry",
        description:
          "Validates `data` against the content type's fields (422 with a per-field error map on " +
          "failure). Slug is normalized and unique per (type, locale).",
        security: [{ cookieAuth: [] }],
        body: createEntryBodySchema,
        response: {
          201: entryResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postEntry,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-content"],
        summary: "Get a content entry",
        operationId: "getEntry",
        security: [{ cookieAuth: [] }],
        params: entryIdParamsSchema,
        response: {
          200: withLabelsOnDetail(entryResponseSchema),
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getEntryById,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id/effective",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-content"],
        summary: "Get an entry's inheritance view (own vs inherited vs effective fields)",
        operationId: "getEntryInheritance",
        security: [{ cookieAuth: [] }],
        params: entryIdParamsSchema,
        response: {
          200: {
            type: "object",
            properties: {
              // Three views of one entry's field values (#1096): its own, what
              // its parent supplies, and the merge a reader sees.
              own: authoredDataSchema,
              inherited: authoredDataSchema,
              effective: authoredDataSchema,
            },
          },
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getEntryEffective,
  );

  fastify.patch<{ Params: { id: string }; Body: UpdateEntryBody }>(
    "/:id",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-content"],
        summary: "Update a content entry",
        operationId: "updateEntry",
        security: [{ cookieAuth: [] }],
        params: entryIdParamsSchema,
        body: updateEntryBodySchema,
        response: {
          200: entryResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    patchEntry,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_destroy,
      schema: {
        tags: ["admin-content"],
        summary: "Soft-delete a content entry",
        operationId: "deleteEntry",
        description:
          "Deleting a nesting entry LIFTS its children to the grandparent (M44 D44.2) — it " +
          "neither cascades nor refuses. When that happened the response is 200 carrying how " +
          "many nodes moved; a delete that restructured nothing keeps its 204.",
        security: [{ cookieAuth: [] }],
        params: entryIdParamsSchema,
        response: {
          200: {
            type: "object",
            required: ["reparented"],
            additionalProperties: false,
            properties: { reparented: { type: "integer" } },
          },
          204: { type: "null" },
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    deleteEntryById,
  );

  fastify.post<{ Params: { id: string } }>(
    "/:id/restore",
    {
      // `can_destroy`: the capability that may take a page away is the one
      // that may put it back (#1103). The reach is computed from the same one.
      onRequest: can_destroy,
      schema: {
        tags: ["admin-content"],
        summary: "Restore a soft-deleted entry, as a draft",
        operationId: "restoreEntry",
        description:
          "Brings a deleted entry back as a DRAFT with its schedule cleared — a person decides " +
          "when it is live again. Its slug and url key are taken back if they are free; if " +
          "somebody took one while it was deleted, it comes back as `<name>-2`, `-3`, … and " +
          "`renamed` says so. It hangs from its nearest live ancestor (`reparented` says when " +
          "that is not its old parent), and comes back in a translation group of its own when " +
          "a sister in its locale took its place (`translationDetached`). No redirect is minted: " +
          "the old name may belong to a live entry now. A live entry is a 409.",
        security: [{ cookieAuth: [] }],
        params: entryIdParamsSchema,
        response: {
          200: restoreEntryResponseSchema,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          // The media mirror re-validates what the entry carries, as it does after
          // every entry write (`syncEntryAttachments`).
          422: errorRef,
        },
      },
    },
    postRestoreEntry,
  );

  fastify.post<{ Params: { id: string } }>(
    "/:id/publish",
    {
      onRequest: can_publish,
      schema: {
        tags: ["admin-content"],
        summary: "Publish a content entry",
        operationId: "publishEntry",
        security: [{ cookieAuth: [] }],
        params: entryIdParamsSchema,
        response: {
          200: entryResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    postPublishEntry,
  );

  fastify.post<{ Params: { id: string } }>(
    "/:id/unpublish",
    {
      onRequest: can_publish,
      schema: {
        tags: ["admin-content"],
        summary: "Unpublish a content entry (back to DRAFT)",
        operationId: "unpublishEntry",
        security: [{ cookieAuth: [] }],
        params: entryIdParamsSchema,
        response: { 200: entryResponseSchema, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    postUnpublishEntry,
  );

  /**
   * Filter discovery for the panel (M44 T44.6d).
   *
   * Declared before `/:id` would match it, so `/admin/entries/filters` reaches
   * this rather than looking for an entry with that id.
   */
  fastify.get<{ Querystring: { surface?: string; type?: string } }>(
    "/filters",
    {
      onRequest: can_list,
      schema: {
        tags: ["admin-content"],
        summary: "The filters the entry list supports, public and admin-only, each marked",
        operationId: "listEntryFilters",
        security: [{ cookieAuth: [] }],
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: { surface: { type: "string" }, type: { type: "string" } },
        },
        response: {
          200: adminFilterDiscoverySchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    getAdminEntryFilters,
  );

  /**
   * Pinning (M44 T44.4a).
   *
   * Gated on `content.*.publish` rather than a new `pin` verb, and that is a
   * decision rather than a shortcut: both verbs decide what the public sees and
   * how prominently, an editor who may publish may certainly pin, and adding a
   * fifteenth action to a vocabulary shared by every resource in the product —
   * so that `orders.pin` and `media.pin` appear in the permission matrix — is a
   * worse trade than reusing the verb that already means this.
   */
  fastify.post<{ Params: { id: string }; Body: { order?: number; until?: string | null } }>(
    "/:id/pin",
    {
      onRequest: can_publish,
      schema: {
        tags: ["admin-content"],
        summary: "Pin a content entry (every locale of it) to the top of its listings",
        operationId: "pinEntry",
        security: [{ cookieAuth: [] }],
        params: entryIdParamsSchema,
        body: {
          type: "object",
          additionalProperties: false,
          properties: {
            // Bounded rather than free: a pin order is a position in a
            // listing, and an unbounded integer is a request input nobody
            // constrained.
            order: { type: "integer", minimum: 0, maximum: 100_000 },
            until: { type: ["string", "null"], format: "date-time", maxLength: 40 },
          },
        },
        response: {
          200: pinResultSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    postPinEntry,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/:id/pin",
    {
      onRequest: can_publish,
      schema: {
        tags: ["admin-content"],
        summary: "Remove an entry's pin (every locale of it)",
        operationId: "unpinEntry",
        security: [{ cookieAuth: [] }],
        params: entryIdParamsSchema,
        response: {
          200: pinResultSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    deletePinEntry,
  );

  /**
   * Placing an entry in its type's tree (M44 T44.5a).
   *
   * `content.*.edit` rather than `publish`: a parent is part of what the entry
   * IS, like its title, and not a decision about what the public sees.
   */
  fastify.put<{ Params: { id: string }; Body: { parentId: string | null } }>(
    "/:id/parent",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-content"],
        summary: "Set (or clear) an entry's parent, moving its subtree with it",
        operationId: "setEntryParent",
        description:
          "Refused when it would make a loop at any chain length, cross a content type or a " +
          "language, or take the tree past the type's depth cap. `parentId: null` lifts the " +
          "entry to a root.",
        security: [{ cookieAuth: [] }],
        params: entryIdParamsSchema,
        body: {
          type: "object",
          required: ["parentId"],
          additionalProperties: false,
          properties: { parentId: { type: ["string", "null"], maxLength: 200 } },
        },
        response: {
          200: {
            type: "object",
            required: ["moved", "path", "depth", "redirects"],
            additionalProperties: false,
            properties: {
              moved: { type: "integer" },
              path: { type: "string" },
              depth: { type: "integer" },
              redirects: { type: "integer" },
            },
          },
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          // A move onto a path an enabled redirect rule holds is refused.
          409: errorRef,
        },
      },
    },
    putEntryParent,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id/terms",
    {
      onRequest: can_view,
      schema: {
        "x-stability": "experimental",
        tags: ["admin-content"],
        summary: "An entry's terms, of every vocabulary",
        operationId: "getEntryTerms",
        description:
          "What `PUT` replaces: the terms its taxonomy fields set and those set directly, a " +
          "vocabulary's together, by name. A retired term is in it, with `isActive: false`.",
        security: [{ cookieAuth: [] }],
        params: entryIdParamsSchema,
        response: {
          200: entryTermsResponseSchema,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getEntryTerms,
  );

  // Directly set an entry's taxonomy term assignments (M13; for types without a
  // TAXONOMY field — otherwise assignment rides the entry's data on save).
  fastify.put<{ Params: { id: string }; Body: { termIds: string[] } }>(
    "/:id/terms",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-content"],
        summary: "Set an entry's taxonomy term assignments",
        operationId: "setEntryTerms",
        security: [{ cookieAuth: [] }],
        params: entryIdParamsSchema,
        body: {
          type: "object",
          required: ["termIds"],
          // `minLength: 1` on the items (#871). An empty string was filtered
          // out by the service, so `{ termIds: [""] }` was a silent
          // clear-everything: the operator asked for one assignment and got
          // none, with a 200. It fails here now, where a non-string already did.
          properties: {
            termIds: { type: "array", items: { type: "string", minLength: 1 } },
          },
          additionalProperties: false,
        },
        response: {
          200: {
            type: "object",
            properties: { termIds: { type: "array", items: { type: "string" } } },
          },
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    putEntryTerms,
  );

  // Translations / sisterhood (M28): create a translation, list the group's
  // availability (sisters + missing locales), link/unlink sisters.
  fastify.post<{ Params: { id: string }; Body: DuplicateEntryInput }>(
    "/:id/duplicate",
    {
      // `create`, not `edit`: duplicating MAKES an entry. Gating it on `edit`
      // would let anyone who may correct a typo mint pieces.
      onRequest: can_create,
      schema: {
        tags: ["admin-content"],
        summary: "Duplicate an entry, carrying the concerns the copy scope names",
        operationId: "duplicateEntry",
        description:
          "Always produces DRAFTS with fresh slugs and url keys, in one transaction. Every copy " +
          "scope concern defaults to ON — an unnamed concern is never quietly excluded. The " +
          "entry's children are carried (D45.2) and the rule is stated in the response; a subtree " +
          "deeper than the documented bound is refused naming the depth rather than truncated.",
        security: [{ cookieAuth: [] }],
        params: entryIdParamsSchema,
        body: duplicateEntryBodySchema,
        response: {
          201: duplicateEntryResponseSchema,
          // No 422. The service's only `ValidationError` is the `count` bound,
          // and `duplicateEntryBodySchema` carries the same bound with
          // `additionalProperties: false` — so every value that could reach the
          // service guard is refused by AJV first, with a 400. The guard stays,
          // for the two in-process callers; the CLAIM that a client will see it
          // does not (#992). Exempted by name in
          // `thrown-status-declarations.test.ts`: that reach is structural and
          // cannot see a schema refusing first, and #1095 records why the
          // inverse direction is a hand-written row rather than a guard.
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          // Two duplicates of one source, at once: each reads its own snapshot,
          // both mint the same next name, and the unique index refuses the
          // loser (#996 AC5). Declared because it is reachable by a client, not
          // only in process — which is the distinction #992 drew for the 422
          // above.
          409: errorRef,
        },
      },
    },
    postEntryDuplicate,
  );

  fastify.post<{
    Params: { id: string };
    Body: { targetLocales?: string[]; force?: boolean; only?: string[]; staleOnly?: boolean };
  }>(
    "/:id/translate",
    {
      // `create`, on the duplication precedent: a translation MAKES entries.
      onRequest: can_create,
      schema: {
        tags: ["admin-content"],
        summary: "Queue a machine translation of this entry into its missing locales",
        operationId: "translateEntry",
        description:
          "Runs on a worker and answers on the job record. Every sister is written COMPLETE or " +
          "not at all, always as a DRAFT, and nothing on this path can publish one (D45.1). " +
          "`force` overwrites an existing sister, and one that is on the site goes back to a draft, so " +
          "it also asks for `content.*.publish`; `only` limits the run to named field paths. " +
          "`staleOnly` re-translates just the machine-written fields the source has moved past, " +
          "in the locales that have a sister — it does NOT need `force`, because a sister is its " +
          "prerequisite rather than an obstacle, and it can only rewrite fields no person has " +
          "touched (#993). Its two refusals are distinct: nothing translated yet, and nothing " +
          "stale. There is no prompt parameter and never will be.",
        security: [{ cookieAuth: [] }],
        params: entryIdParamsSchema,
        body: requestTranslationBodySchema,
        response: {
          202: translationJobResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
          429: errorRef,
        },
      },
    },
    postEntryTranslateRequest,
  );

  fastify.get<{ Params: { id: string; jobId: string } }>(
    "/:id/translate/:jobId",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-content"],
        summary: "Read a translation job, with the per-field reasons behind a failure",
        operationId: "getEntryTranslationJob",
        security: [{ cookieAuth: [] }],
        params: {
          type: "object",
          required: ["id", "jobId"],
          properties: { id: { type: "string" }, jobId: { type: "string" } },
        },
        response: {
          200: translationJobResponseSchema,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getEntryTranslationJob,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id/translation-coverage",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-content"],
        summary: "Translation coverage for this entry's sisterhood — covered, stale and missing",
        operationId: "getEntryTranslationCoverage",
        description:
          "Three states, not two: a sister whose source has moved on since a machine wrote it is " +
          "STALE, and counting it as covered would be a green number saying a page is finished " +
          "when it is not. A HUMAN-authored sister is never called stale — it carries " +
          "`reviewNeeded` instead, and nothing acts on that automatically.",
        security: [{ cookieAuth: [] }],
        params: entryIdParamsSchema,
        response: {
          200: entryCoverageResponseSchema,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getEntryCoverageReport,
  );

  // `can_view`, like every other per-entry read in this file. It declared
  // `can_create` — the POST below it — so reading which sisters an entry has
  // asked for the right to MAKE one (#952's shape, found by the same rule).
  fastify.get<{ Params: { id: string } }>(
    "/:id/translations",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-content"],
        summary: "List an entry's translation group (sisters + missing locales)",
        operationId: "getEntryTranslationGroup",
        security: [{ cookieAuth: [] }],
        params: entryIdParamsSchema,
        response: {
          200: translationGroupResponseSchema,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getEntryTranslations,
  );

  fastify.post<{
    Params: { id: string };
    Body: { locale: string; slug?: string; mode?: "clone" | "blank" };
  }>(
    "/:id/translations",
    {
      onRequest: can_create,
      schema: {
        tags: ["admin-content"],
        summary: "Create a translation of an entry (DRAFT, joins its sisterhood group)",
        operationId: "createEntryTranslation",
        description:
          "`mode:clone` (default) copies the source's data/seo/blocks/specs as a starting draft; " +
          "`blank` starts empty. 409 if a sister already exists in that locale.",
        security: [{ cookieAuth: [] }],
        params: entryIdParamsSchema,
        body: createTranslationBodySchema,
        response: {
          201: entryResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postEntryTranslation,
  );

  fastify.post<{ Params: { id: string }; Body: { targetEntryId: string } }>(
    "/:id/translations/link",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-content"],
        summary: "Link this entry to another as sisters (merge their groups)",
        operationId: "linkEntryTranslation",
        security: [{ cookieAuth: [] }],
        params: entryIdParamsSchema,
        body: linkTranslationBodySchema,
        response: {
          200: translationGroupResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postEntryTranslationLink,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/:id/translations/link",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-content"],
        summary: "Detach this entry from its group into a fresh singleton group",
        operationId: "unlinkEntryTranslation",
        security: [{ cookieAuth: [] }],
        params: entryIdParamsSchema,
        response: { 200: entryResponseSchema, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    deleteEntryTranslationLink,
  );

  // Scheduling (M16): set/clear a future publish/unpublish time.
  fastify.patch<{
    Params: { id: string };
    Body: { publishAt?: string | null; unpublishAt?: string | null };
  }>(
    "/:id/schedule",
    {
      onRequest: can_publish,
      schema: {
        tags: ["admin-content"],
        summary: "Schedule (or clear) an entry's future publish/unpublish",
        operationId: "scheduleEntry",
        security: [{ cookieAuth: [] }],
        params: entryIdParamsSchema,
        body: {
          type: "object",
          properties: {
            publishAt: { type: ["string", "null"], format: "date-time" },
            unpublishAt: { type: ["string", "null"], format: "date-time" },
          },
          additionalProperties: false,
          minProperties: 1,
        },
        response: {
          200: entryResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    patchEntrySchedule,
  );

  // Preview (M16): mint a short-lived token for the frontend's draft mode.
  fastify.post<{ Params: { id: string } }>(
    "/:id/preview-token",
    {
      onRequest: can_create,
      schema: {
        tags: ["admin-content"],
        summary: "Mint a short-lived preview token for an entry (draft mode)",
        operationId: "mintEntryPreviewToken",
        security: [{ cookieAuth: [] }],
        params: entryIdParamsSchema,
        response: {
          201: {
            type: "object",
            required: ["token", "expiresInSeconds"],
            properties: {
              token: { type: "string" },
              expiresInSeconds: { type: "integer" },
              url: { type: ["string", "null"] },
            },
          },
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    postPreviewToken,
  );

  // Revocation (M46 T46.3c). The SAME permission as minting, deliberately:
  // whoever may hand out a preview link must be able to take it back, and any
  // narrower rule produces the state where a link has leaked and the person who
  // leaked it cannot stop it.
  fastify.post<{ Params: { id: string } }>(
    "/:id/preview-token/revoke",
    {
      onRequest: can_create,
      schema: {
        tags: ["admin-content"],
        summary: "Revoke every outstanding preview link for this entry",
        operationId: "revokeEntryPreviewTokens",
        security: [{ cookieAuth: [] }],
        params: entryIdParamsSchema,
        response: {
          200: {
            type: "object",
            required: ["generation"],
            properties: { generation: { type: "integer" } },
          },
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    postPreviewTokenRevoke,
  );

  // Version history + rollback (M16).
  fastify.get<{ Params: { id: string }; Querystring: { page?: number; pageSize?: number } }>(
    "/:id/versions",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-content"],
        summary: "List an entry's version history (newest first)",
        operationId: "listEntryVersions",
        security: [{ cookieAuth: [] }],
        params: entryIdParamsSchema,
        querystring: listVersionsQuerySchema,
        response: {
          200: versionListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getEntryVersions,
  );

  fastify.get<{ Params: { id: string; versionId: string } }>(
    "/:id/versions/:versionId",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-content"],
        summary: "Get a single entry version (full snapshot)",
        operationId: "getEntryVersion",
        security: [{ cookieAuth: [] }],
        params: versionParamsSchema,
        response: { 200: versionDetailResponseSchema, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    getEntryVersion,
  );

  fastify.post<{ Params: { id: string; versionId: string } }>(
    "/:id/versions/:versionId/rollback",
    {
      // 🔴 `can_edit`, and it was `can_create` (#1097). The handler computes its
      // organisation reach from `content.*.edit`, so the route gated on one
      // permission and derived its reach from another. The handler is the
      // considered side: a rollback restores an existing entry as a draft — it
      // edits a page, it does not bring one into existence.
      onRequest: can_edit,
      schema: {
        tags: ["admin-content"],
        summary: "Roll an entry back to a version (restored as a DRAFT)",
        operationId: "rollbackEntryVersion",
        security: [{ cookieAuth: [] }],
        params: versionParamsSchema,
        response: {
          200: entryResponseSchema,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postRollbackEntry,
  );

  // Spec authoring (M15): the resolved spec form + values + per-entry disable.
  // `can_view`, like every other per-entry read in this file. It declared
  // `can_edit` — the PUT below it — so reading the resolved spec form asked for
  // the right to fill it in.
  fastify.get<{ Params: { id: string } }>(
    "/:id/specs",
    {
      onRequest: [requireFeature("specs"), can_view],
      schema: {
        tags: ["admin-content"],
        summary: "Get an entry's resolved spec form + values + disable lists",
        operationId: "getEntrySpecs",
        security: [{ cookieAuth: [] }],
        params: entryIdParamsSchema,
        response: {
          200: entrySpecViewResponseSchema,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getEntrySpecs,
  );

  fastify.put<{ Params: { id: string }; Body: PutEntrySpecBody }>(
    "/:id/specs",
    {
      onRequest: [requireFeature("specs"), can_edit],
      schema: {
        tags: ["admin-content"],
        summary: "Fill an entry's spec values + disable a group or a single key",
        operationId: "setEntrySpecs",
        security: [{ cookieAuth: [] }],
        params: entryIdParamsSchema,
        body: putEntrySpecBodySchema,
        response: {
          200: entrySpecViewResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    putEntrySpecs,
  );
}
