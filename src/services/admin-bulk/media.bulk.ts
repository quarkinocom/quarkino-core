import { checkDeleteMedia, deleteMedia, getMediaInOrganization } from "../media/media.service.js";
import { defineBulkAction } from "./define.js";
import type { BulkActionDefinition } from "./types.js";

/**
 * Media bulk actions (D12 of #1470).
 *
 * Never forced: an asset something still shows fails by itself with the refusal
 * the single-record route gives, and the rest of the selection goes. Forcing is
 * one asset's decision, made on its own usages.
 */
export const mediaBulkActions: BulkActionDefinition[] = [
  defineBulkAction({
    resource: "media",
    action: "delete",
    label: "Delete",
    capability: "media:manage",
    // One by one the route asks for media.destroy; so does the batch (F-408).
    permission: "media.destroy",
    check: async (id, _params, ctx) => {
      await checkDeleteMedia(id, ctx.organizationId);
    },
    run: async (id, _params, ctx) => {
      await getMediaInOrganization(id, ctx.organizationId);
      await deleteMedia(id, undefined, { actorId: ctx.actorId, cause: "operator" });
    },
  }),
];
