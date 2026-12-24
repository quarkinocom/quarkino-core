import { FormSubmissionStatus } from "../../generated/prisma/enums.js";
import { BadRequestError } from "../../utils/app-error.js";
import {
  checkSubmissionExists,
  markSubmissionRead,
  updateSubmissionStatus,
} from "../form/form-submission-admin.service.js";
import { defineBulkAction } from "./define.js";
import type { BulkActionDefinition } from "./types.js";

const STATUSES = new Set<string>(Object.values(FormSubmissionStatus));

/** Lead/submission bulk actions. */
export const submissionsBulkActions: BulkActionDefinition[] = [
  defineBulkAction({
    resource: "submissions",
    action: "mark_read",
    label: "Mark read",
    capability: "submissions:manage",
    feature: "forms",
    check: async (id, _params, ctx) => {
      await checkSubmissionExists(id, ctx.organizationId);
    },
    run: async (id, _params, ctx) => {
      await markSubmissionRead(id, true, ctx.organizationId);
    },
  }),
  defineBulkAction({
    resource: "submissions",
    action: "mark_unread",
    label: "Mark unread",
    capability: "submissions:manage",
    feature: "forms",
    check: async (id, _params, ctx) => {
      await checkSubmissionExists(id, ctx.organizationId);
    },
    run: async (id, _params, ctx) => {
      await markSubmissionRead(id, false, ctx.organizationId);
    },
  }),
  defineBulkAction({
    resource: "submissions",
    action: "set_status",
    label: "Set lead status",
    capability: "submissions:manage",
    feature: "forms",
    params: [
      {
        key: "status",
        type: "string",
        required: true,
        description: "The status every selected submission gets.",
        values: () => [...STATUSES],
      },
    ],
    parseParams: (params) => {
      if (typeof params.status !== "string" || !STATUSES.has(params.status)) {
        throw new BadRequestError({ messageKey: "admin.params_submission_status_invalid" });
      }
    },
    check: async (id, _params, ctx) => {
      await checkSubmissionExists(id, ctx.organizationId);
    },
    run: async (id, params, ctx) => {
      await updateSubmissionStatus(id, params.status as FormSubmissionStatus, ctx.organizationId);
    },
  }),
];
