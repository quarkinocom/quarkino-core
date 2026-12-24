import { BadRequestError } from "../../utils/app-error.js";
import { changeCaseStatus, checkCaseStatusChange } from "../case/case-admin.service.js";
import { defineBulkAction, NOTE_PARAM } from "./define.js";
import type { BulkActionDefinition } from "./types.js";

/**
 * Case bulk actions. `set_status` moves each selected case to one target status,
 * validated per-case against its type's configured transitions — a case that
 * can't legally move fails individually (its result carries the error). The
 * per-case customer email is SUPPRESSED (D1): a batch emits one ops summary, not
 * N emails; the in-app feed notification still fires for each owner.
 */
export const casesBulkActions: BulkActionDefinition[] = [
  defineBulkAction({
    resource: "cases",
    action: "set_status",
    label: "Set case status",
    capability: "cases:manage",
    feature: "cases",
    params: [
      {
        key: "status",
        type: "string",
        required: true,
        description:
          "The key of the status every selected case gets. A case's statuses are its content " +
          "type's: one the type does not have fails that case alone.",
      },
      NOTE_PARAM,
    ],
    parseParams: (params) => {
      if (typeof params.status !== "string" || !params.status.trim()) {
        throw new BadRequestError({ messageKey: "admin.params_status_must_be_a_status" });
      }
    },
    check: async (id, params, ctx) => {
      await checkCaseStatusChange(
        { id: ctx.actorId, reach: { organizationId: ctx.organizationId, orgScope: "own_org" } },
        id,
        params.status as string,
      );
    },
    run: async (id, params, ctx) => {
      await changeCaseStatus(
        { id: ctx.actorId, reach: { organizationId: ctx.organizationId, orgScope: "own_org" } },
        id,
        {
          status: params.status as string,
          ...(typeof params.note === "string" ? { note: params.note } : {}),
        },
        { notifyOwner: false },
      );
    },
  }),
];
