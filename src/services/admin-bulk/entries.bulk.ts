import {
  checkDeleteEntry,
  checkPublishEntry,
  checkUnpublishEntry,
  deleteEntryForAdmin,
  publishEntryForAdmin,
  unpublishEntryForAdmin,
} from "../content/entry-admin.service.js";
import { checkDuplicateEntry, duplicateEntry } from "../content/entry-duplicate.service.js";
import {
  checkPinEntry,
  checkUnpinEntry,
  pinEntry,
  unpinEntry,
} from "../content/entry-pin.service.js";
import { COPY_CONCERNS, type CopyScope } from "../content/duplicate/scope.js";
import { BadRequestError } from "../../utils/app-error.js";
import { defineBulkAction } from "./define.js";
import type { AdminAccess } from "../authz/admin-access.js";
import type { BulkActionContext } from "./types.js";
import type { BulkActionDefinition } from "./types.js";

/**
 * The copy scope, read out of a bulk request's params (M45 T45.1d).
 *
 * Validated ONCE, before the loop, and refused as a whole: a misspelled
 * concern silently taking its default would mean twenty entries copied with
 * something the operator believed they had excluded, and no way to tell which.
 */
function parseScope(params: Record<string, unknown>): Partial<CopyScope> {
  const raw = params.scope;
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new BadRequestError({ messageKey: "entry.duplicate_scope_invalid" });
  }
  const out: Partial<CopyScope> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!(COPY_CONCERNS as readonly string[]).includes(key) || typeof value !== "boolean") {
      throw new BadRequestError({ messageKey: "entry.duplicate_scope_invalid" });
    }
    Object.assign(out, { [key]: value });
  }
  return out;
}

/**
 * The pin params, validated ONCE before the loop (M44 T44.4b).
 *
 * `order` may be a single number for the whole selection, or a map of
 * `{ entryId: order }` so a drag-and-drop sends the arrangement it produced.
 * A malformed value refuses the whole request rather than pinning half a
 * listing to position zero.
 */
function parsePinParams(params: Record<string, unknown>): {
  order: number | undefined;
  until: Date | null;
  orderById: Record<string, number>;
} {
  const orderById: Record<string, number> = {};
  let order: number | undefined;
  const raw = params.order;
  if (typeof raw === "number") {
    if (!Number.isInteger(raw))
      throw new BadRequestError({ messageKey: "entry.pin_order_not_integer" });
    order = raw;
  } else if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof value !== "number" || !Number.isInteger(value)) {
        throw new BadRequestError({ messageKey: "entry.pin_order_not_integer" });
      }
      orderById[id] = value;
    }
  } else if (raw !== undefined && raw !== null) {
    throw new BadRequestError({ messageKey: "entry.pin_order_not_integer" });
  }

  let until: Date | null = null;
  if (typeof params.until === "string") {
    const parsed = new Date(params.until);
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestError({ messageKey: "entry.pin_until_invalid" });
    }
    until = parsed;
  } else if (params.until !== undefined && params.until !== null) {
    throw new BadRequestError({ messageKey: "entry.pin_until_invalid" });
  }

  return { order, until, orderById };
}

/** Content-entry bulk actions — delegate to the single-record admin service. */
/**
 * The bulk context's two access axes, as one value (#867).
 *
 * The runner already resolves both — `organizationId` since T33.5b and `viewer`
 * since #1010 — and the services now take them together, because a row can be
 * out of reach for two unrelated reasons and passing them separately is what
 * lets a caller apply one and forget the other.
 */
function accessOf(ctx: BulkActionContext): AdminAccess {
  return { organizationId: ctx.organizationId, orgScope: "own_org", viewer: ctx.viewer };
}

export const entriesBulkActions: BulkActionDefinition[] = [
  defineBulkAction({
    resource: "entries",
    action: "publish",
    label: "Publish",
    capability: "content:manage",
    check: async (id, _params, ctx) => {
      await checkPublishEntry(id, accessOf(ctx), ctx.actorId);
    },
    run: async (id, _params, ctx) => {
      await publishEntryForAdmin(id, accessOf(ctx), ctx.actorId);
    },
  }),
  defineBulkAction({
    resource: "entries",
    action: "unpublish",
    label: "Unpublish",
    capability: "content:manage",
    check: async (id, _params, ctx) => {
      await checkUnpublishEntry(id, accessOf(ctx));
    },
    run: async (id, _params, ctx) => {
      await unpublishEntryForAdmin(id, accessOf(ctx), ctx.actorId);
    },
  }),
  // Duplication (M45 T45.1d). Per-id, through the same service the single
  // endpoint calls, so a bulk copy and a copy cannot behave differently — and
  // each copy records its own origin rather than the batch's.
  defineBulkAction({
    resource: "entries",
    action: "duplicate",
    label: "Duplicate",
    capability: "content:manage",
    params: [
      {
        key: "scope",
        type: "object",
        required: false,
        description:
          "What is copied, as `{ <part>: true or false }` with the parts " +
          `${COPY_CONCERNS.map((concern) => `\`${concern}\``).join(", ")}. A part left out is ` +
          "as a single duplicate has it.",
      },
    ],
    parseParams: (params) => {
      parseScope(params);
    },
    check: async (id, params, ctx) => {
      await checkDuplicateEntry(id, { scope: parseScope(params) }, accessOf(ctx));
    },
    run: async (id, params, ctx) => {
      // The bulk pre-flight already refused a selection this actor may not see;
      // narrowing again here is the belt the caller-supplied ids need, because
      // the ids come from the request rather than from a scoped list.
      await duplicateEntry(id, { scope: parseScope(params) }, ctx.actorId, {
        organizationId: ctx.organizationId,
        orgScope: "own_org",
        viewer: ctx.viewer,
      });
    },
  }),
  // Pinning (M44 T44.4b). Reordering twenty entries is ONE request through the
  // registry that already exists, rather than a bespoke endpoint — and
  // `pinned_order` comes from the params so a drag-and-drop sends the whole
  // arrangement rather than twenty racing writes.
  defineBulkAction({
    resource: "entries",
    action: "pin",
    label: "Pin",
    capability: "content:manage",
    params: [
      {
        key: "order",
        type: "integer",
        required: false,
        description:
          "The position of every selected entry, or `{ <entry id>: position }` for one each. " +
          "Omitted: 0.",
      },
      {
        key: "until",
        type: "date-time",
        required: false,
        description: "When the pin ends. Omitted or null: it does not.",
      },
    ],
    parseParams: (params) => {
      parsePinParams(params);
    },
    check: async (id, params, ctx) => {
      const { order, until, orderById } = parsePinParams(params);
      await checkPinEntry(id, accessOf(ctx), { order: orderById[id] ?? order ?? 0, until });
    },
    run: async (id, params, ctx) => {
      const { order, until, orderById } = parsePinParams(params);
      // A per-id order takes precedence, so one request can carry a whole
      // arrangement; a single number pins the selection to one position.
      await pinEntry(
        id,
        ctx.actorId,
        { organizationId: ctx.organizationId, orgScope: "own_org", viewer: ctx.viewer },
        { order: orderById[id] ?? order ?? 0, until },
      );
    },
  }),
  defineBulkAction({
    resource: "entries",
    action: "unpin",
    label: "Unpin",
    capability: "content:manage",
    check: async (id, _params, ctx) => {
      await checkUnpinEntry(id, accessOf(ctx));
    },
    run: async (id, _params, ctx) => {
      await unpinEntry(id, ctx.actorId, {
        organizationId: ctx.organizationId,
        orgScope: "own_org",
        viewer: ctx.viewer,
      });
    },
  }),
  defineBulkAction({
    resource: "entries",
    action: "delete",
    label: "Delete",
    capability: "content:manage",
    check: async (id, _params, ctx) => {
      await checkDeleteEntry(id, accessOf(ctx));
    },
    run: async (id, _params, ctx) => {
      await deleteEntryForAdmin(id, accessOf(ctx));
    },
  }),
];
