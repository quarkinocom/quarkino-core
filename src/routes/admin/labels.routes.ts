import type { FastifyInstance } from "fastify";
import {
  deleteLabelAssignment,
  deleteLabelById,
  getLabelOperators,
  getLabelsOnRecord,
  getLabels,
  patchLabel,
  postLabel,
  putLabelAssignment,
  putLabelOperators,
} from "../../controllers/admin/admin-label.controller.js";
import {
  createLabelBodySchema,
  labelAssignParamsSchema,
  labelIdParamsSchema,
  labelListQuerySchema,
  labelOnRecordParamsSchema,
  updateLabelBodySchema,
  labelListResponseSchema,
  labelOperatorsBodySchema,
  labelOperatorsResponseSchema,
  labelResponseSchema,
  labelsOnRecordResponseSchema,
} from "../../models/labels/label.schemas.js";
import { instanceOnly } from "../../plugins/instance-guard.js";
import { errorRef } from "../../models/common.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";

/**
 * Cross-entity labels (M37 T37.4a).
 *
 * Assignment is idempotent by design: `PUT` and `DELETE` state the END STATE
 * rather than an operation, which is what makes a bulk apply over a selection
 * that already includes labelled rows the normal case instead of a partial
 * failure.
 */
export default function adminLabelRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  // A label is shared by every organisation, and the list of who may use it names
  // the operators of all of them (#222): one of them neither reads nor replaces it.
  const operatorsOfTheInstance = instanceOnly("content:manage", "label.operators_instance_only");
  // The words themselves are shared as well; putting one on a record is not.
  const words = instanceOnly("content:manage", "organization.instance_only");

  fastify.get<{ Querystring: ListQueryInput & { ownerType?: string } }>(
    "/",
    {
      schema: {
        tags: ["admin-labels"],
        summary: "List the operational labels",
        operationId: "listLabels",
        security: [{ cookieAuth: [] }],
        querystring: labelListQuerySchema,
        response: { 200: labelListResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    getLabels,
  );

  fastify.post<{
    Body: {
      key: string;
      name: string;
      colour?: string | null;
      description?: string | null;
      applicableOwnerTypes?: string[];
      sortOrder?: number;
      parentId?: string | null;
    };
  }>(
    "/",
    {
      onRequest: words,
      schema: {
        tags: ["admin-labels"],
        summary: "Create a label",
        operationId: "createLabel",
        security: [{ cookieAuth: [] }],
        body: createLabelBodySchema,
        response: {
          201: labelResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postLabel,
  );

  fastify.patch<{
    Params: { id: string };
    Body: { name?: string; translations?: Record<string, { name: string }> };
  }>(
    "/:id",
    {
      onRequest: words,
      schema: {
        tags: ["admin-labels"],
        summary: "Rename a label, and name it in other languages",
        operationId: "updateLabel",
        "x-stability": "experimental",
        description:
          "The name and its translations (locale → name) and nothing else: the key never " +
          "changes, so saved filters keep working. Every language must be enabled; a refused " +
          "one leaves the name as it was. Recorded in the audit log with the name before and after.",
        security: [{ cookieAuth: [] }],
        params: labelIdParamsSchema,
        body: updateLabelBodySchema,
        response: {
          200: labelResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    patchLabel,
  );

  /**
   * The labels on one record (#133). A static `records` first segment, so it can
   * be read as neither `/:id/operators` nor `/:key/on/...`.
   */
  fastify.get<{ Params: { ownerType: string; ownerId: string } }>(
    "/records/:ownerType/:ownerId",
    {
      schema: {
        tags: ["admin-labels"],
        summary: "The labels on one record",
        operationId: "listLabelsOnRecord",
        "x-stability": "experimental",
        description:
          "Every label on the record, with its name in the caller's language and whether the " +
          "caller may apply it (`canApply`): a label kept for other operators is shown, flagged. " +
          "Behind the same gate as putting a label on: the desk's own capability, and a record " +
          "the caller's organisation reaches.",
        security: [{ cookieAuth: [] }],
        params: labelOnRecordParamsSchema,
        response: {
          200: labelsOnRecordResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getLabelsOnRecord,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: words,
      schema: {
        tags: ["admin-labels"],
        summary: "Delete a label and every mark it made",
        operationId: "deleteLabel",
        description:
          "The assignments go with it. How many were removed is recorded in the audit log, " +
          "because that count cannot be recovered afterwards.",
        security: [{ cookieAuth: [] }],
        params: labelIdParamsSchema,
        response: {
          204: { type: "null" },
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    deleteLabelById,
  );

  /**
   * Who may use a label (M56 T56.7, #227).
   *
   * Declared before `/:key/on/...` so `:id/operators` cannot be read as an
   * assignment path, and gated by the same capability that edits the label:
   * deciding who may use a label is deciding what the label IS.
   */
  fastify.get<{ Params: { id: string } }>(
    "/:id/operators",
    {
      onRequest: operatorsOfTheInstance,
      schema: {
        tags: ["admin-labels"],
        summary: "Which operators may use this label",
        operationId: "listLabelOperators",
        description:
          "An EMPTY list means every operator holding the labels gate — which is the state every " +
          "label starts in, so an instance that has never restricted one is unchanged. Ids only: " +
          "a permission list is not a directory.",
        security: [{ cookieAuth: [] }],
        params: labelIdParamsSchema,
        response: {
          200: labelOperatorsResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getLabelOperators,
  );

  fastify.put<{ Params: { id: string }; Body: { userIds: string[] } }>(
    "/:id/operators",
    {
      onRequest: operatorsOfTheInstance,
      schema: {
        tags: ["admin-labels"],
        summary: "Replace the operators who may use this label",
        operationId: "setLabelOperators",
        description:
          "The END STATE, like every other write here. An empty array gives the label back to " +
          "everybody. The list is enforced on the ASSIGNMENT endpoints as well as on the list " +
          "read: an operator who is not on it cannot apply the label by naming its key, which " +
          "is the difference between a control and a filtered dropdown.",
        security: [{ cookieAuth: [] }],
        params: labelIdParamsSchema,
        body: labelOperatorsBodySchema,
        response: {
          200: labelOperatorsResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    putLabelOperators,
  );

  fastify.put<{ Params: { key: string; ownerType: string; ownerId: string } }>(
    "/:key/on/:ownerType/:ownerId",
    {
      schema: {
        tags: ["admin-labels"],
        summary: "Put a label on a record (idempotent)",
        operationId: "applyLabelToRecord",
        security: [{ cookieAuth: [] }],
        params: labelAssignParamsSchema,
        response: {
          200: labelsOnRecordResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    putLabelAssignment,
  );

  fastify.delete<{ Params: { key: string; ownerType: string; ownerId: string } }>(
    "/:key/on/:ownerType/:ownerId",
    {
      schema: {
        tags: ["admin-labels"],
        summary: "Take a label off a record (idempotent)",
        operationId: "removeLabelFromRecord",
        security: [{ cookieAuth: [] }],
        params: labelAssignParamsSchema,
        response: {
          200: labelsOnRecordResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    deleteLabelAssignment,
  );
}
