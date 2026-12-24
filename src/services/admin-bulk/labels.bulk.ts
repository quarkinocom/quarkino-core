import { defineBulkAction } from "./define.js";
import { assignLabel, checkLabelChange, removeLabel } from "../labels/label.service.js";
import { BadRequestError } from "../../utils/app-error.js";
import type { NO_CAPABILITIES } from "../authz/capabilities.js";
import type { BulkActionDefinition, BulkParam } from "./types.js";

/**
 * Applying and removing a label across a selection (M37 T37.4b).
 *
 * A mark you cannot apply in bulk is a mark nobody uses: the whole reason to
 * have a label is to put it on the forty rows a filter just produced.
 *
 * The scope check is not here. `runBulkAction` runs
 * `assertSelectionVisible` before any row is touched (M33 T33.3b), so a
 * selection containing rows the actor may not see fails atomically — nothing is
 * modified, and the caller learns how many, not which. Re-checking here would
 * be a second source of truth for the same decision, and the dangerous kind:
 * bulk label application is the fastest way to modify many rows.
 */
const labelParam = (params: Record<string, unknown>): string => {
  const key = params.label;
  if (typeof key !== "string" || key.length === 0) {
    throw new BadRequestError({ messageKey: "label.bulk_requires_label" });
  }
  return key;
};

const LABEL_PARAM: BulkParam = {
  key: "label",
  type: "string",
  required: true,
  description:
    "The label's `key`, not its id or name. `GET /admin/labels/?ownerType=` lists the ones a " +
    "record of this kind may carry.",
};

/**
 * The resources a label may be applied to in bulk, each with its own capability
 * and — where the resource itself is optional — its white-label feature.
 *
 * The feature matters as much as the capability: an instance with `cases`
 * switched off must show no trace of cases anywhere, and a bulk action offering
 * to label them would be exactly the trace M23's gating exists to remove.
 */
const RESOURCES = [
  { resource: "entries", capability: "content:manage" },
  { resource: "orders", capability: "orders:manage", feature: "checkout" },
  { resource: "users", capability: "users:manage" },
  { resource: "cases", capability: "cases:manage", feature: "cases" },
] as const;

export const labelsBulkActions: BulkActionDefinition[] = RESOURCES.flatMap(
  ({ resource, capability, ...rest }) => {
    const feature = "feature" in rest ? { feature: rest.feature } : {};
    return [
      defineBulkAction({
        resource,
        action: "apply_label",
        label: "Apply label",
        capability,
        ...feature,
        params: [LABEL_PARAM],
        parseParams: (params) => void labelParam(params),
        check: async (id, params, ctx) => {
          await checkLabelChange(
            {
              id: ctx.actorId,
              capabilities: bulkCapabilities(capability),
              reach: { organizationId: ctx.organizationId, orgScope: "own_org" },
            },
            labelParam(params),
            resource,
            id,
            "apply",
          );
        },
        run: async (id, params, ctx) => {
          // The capability was already checked by the bulk runner for this
          // resource; the service re-derives it from the actor's set, so it is
          // handed the same answer rather than a wider one.
          await assignLabel(
            {
              id: ctx.actorId,
              capabilities: bulkCapabilities(capability),
              // `own_org`, not the runner's own scope: a bulk run is driven by
              // a selection the operator's own narrowed list produced, and the
              // selection check above it is the place a wider reach belongs
              // if one is ever wanted. Here it would widen every row silently.
              reach: { organizationId: ctx.organizationId, orgScope: "own_org" },
            },
            labelParam(params),
            resource,
            id,
          );
        },
      }),
      defineBulkAction({
        resource,
        action: "remove_label",
        label: "Remove label",
        capability,
        ...feature,
        params: [LABEL_PARAM],
        parseParams: (params) => void labelParam(params),
        check: async (id, params, ctx) => {
          await checkLabelChange(
            {
              id: ctx.actorId,
              capabilities: bulkCapabilities(capability),
              reach: { organizationId: ctx.organizationId, orgScope: "own_org" },
            },
            labelParam(params),
            resource,
            id,
            "remove",
          );
        },
        run: async (id, params, ctx) => {
          await removeLabel(
            {
              id: ctx.actorId,
              capabilities: bulkCapabilities(capability),
              // `own_org`, not the runner's own scope: a bulk run is driven by
              // a selection the operator's own narrowed list produced, and the
              // selection check above it is the place a wider reach belongs
              // if one is ever wanted. Here it would widen every row silently.
              reach: { organizationId: ctx.organizationId, orgScope: "own_org" },
            },
            labelParam(params),
            resource,
            id,
          );
        },
      }),
    ];
  },
);

/**
 * The label actions on one resource: each is owned by the module owning the
 * resource (M72 T72.2), so labelling orders is commerce's and cases
 * engagement's, and each vanishes with its module.
 */
export function labelBulkActionsOn(
  resource: (typeof RESOURCES)[number]["resource"],
): readonly BulkActionDefinition[] {
  return labelsBulkActions.filter((def) => def.resource === resource);
}

/**
 * The capability the runner already required, as a set the service can read.
 *
 * This used to say `BulkActionContext` carries no capability set. It does now
 * (#987) — `orders:advance` has to put a per-TRANSITION capability to the
 * actor, which the runner cannot answer in advance — so the reason has to be
 * restated as what it actually is, and it survives the change: the runner
 * refuses this action outright unless the actor holds exactly this capability,
 * so handing the label service exactly it passes the answer that was already
 * given and can never pass a wider one. Substituting `ctx.capabilities` here
 * would hand a row-level service the actor's whole grant for a decision the
 * runner has already taken, which is the second, looser answer this narrowing
 * exists to prevent.
 */
function bulkCapabilities(capability: Parameters<typeof defineBulkAction>[0]["capability"]) {
  return new Set([capability]) as typeof NO_CAPABILITIES;
}
