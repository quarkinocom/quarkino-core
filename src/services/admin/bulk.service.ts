import type {} from "../../generated/prisma/enums.js";
import { AppError, BadRequestError, ForbiddenError } from "../../utils/app-error.js";
import { type CapabilitySet } from "../authz/capabilities.js";
import { getFeatureStates, isFeatureEnabled } from "../features/feature-flags.service.js";
import { recordAudit } from "../audit/audit.service.js";
import { logger } from "../../lib/logger.js";
import { resolveMessage } from "../../i18n/message-catalog.js";
import { FALLBACK_LOCALE } from "../../i18n/locales.js";
import { notify } from "../notifications/notify.js";
import { assertResourceAllowed } from "./admin-resources.js";
import { bulkActionAllowed, bulkActionsForAdmin, getBulkAction } from "../admin-bulk/registry.js";
import { assertSelectionVisible } from "../admin-bulk/selection-visibility.js";
import type { Viewer } from "../authz/visibility.js";
import type {
  BulkActionDefinition,
  BulkActionInfo,
  BulkParamInfo,
  BulkResultItem,
  BulkRunResult,
} from "../admin-bulk/types.js";

/** Hard cap on ids per synchronous request (D2). Larger sets → a queued job (IDEA-21.5). */
export const MAX_BULK_IDS = 200;

/** Fire the ops summary when a batch is at least this large (or partially fails). */
const OPS_SUMMARY_THRESHOLD = 50;

export interface BulkActor {
  id: string;
  capabilities: CapabilitySet;
  /** Who is asking, for the per-record visibility pre-flight (M33 T33.3b). */
  viewer: Viewer;
  /** Which organisation they are acting as (M33 T33.5b). */
  organizationId: string;
}

export interface BulkInput {
  action: string;
  ids: string[];
  params?: Record<string, unknown>;
  dryRun?: boolean;
}

/**
 * One record's outcome, from the real run and from the rehearsal alike, so a
 * refusal reads the same in both. A refusal the code meant (an `AppError`)
 * carries its own sentence and key. Anything else is a fault whose text, a
 * database driver's included, is not the operator's to read or the result's to
 * store (F-083): it is logged, and the row says only that it failed.
 */
async function settleItem(
  resource: string,
  action: string,
  id: string,
  attempt: () => Promise<void>,
): Promise<BulkResultItem> {
  try {
    await attempt();
    return { id, ok: true };
  } catch (err) {
    if (!(err instanceof AppError)) {
      logger.error({ err, resource, action, id }, "bulk action item failed");
    }
    return {
      id,
      ok: false,
      ...(err instanceof AppError
        ? { error: err.message, ...(err.messageKey ? { errorKey: err.messageKey } : {}) }
        : { error: "Something went wrong.", errorKey: "INTERNAL_SERVER_ERROR" }),
    };
  }
}

/**
 * Runs a bulk action across ids with per-record failure isolation (D1/D2).
 * Guards run before any mutation: unknown resource → 400, missing capability →
 * 403, unknown action → 400, empty/over-cap ids → 400, invalid params → 400.
 * Each id is then attempted independently; one failure never aborts the batch.
 */
export async function runBulkAction(
  actor: BulkActor,
  resource: string,
  input: BulkInput,
): Promise<BulkRunResult> {
  assertResourceAllowed(resource, actor.capabilities);

  const def = getBulkAction(resource, input.action);
  if (!def) {
    throw new BadRequestError({
      messageKey: "admin.unknown_action",
      params: { action: input.action, resource },
    });
  }
  if (!bulkActionAllowed(actor.capabilities, def)) {
    throw new ForbiddenError({
      messageKey: "admin.missing_capability_action",
      params: { action: input.action },
    });
  }
  // A disabled white-label feature's actions are unavailable (M23) — 400, as if
  // the action isn't registered on this instance.
  if (def.feature && !(await isFeatureEnabled(def.feature))) {
    throw new BadRequestError({
      messageKey: "admin.unknown_action",
      params: { action: input.action, resource },
    });
  }

  const ids = [...new Set(input.ids)];
  // Ids the caller sent more than once. Deduplicated above, so they are never
  // attempted a second time — and without recording them the audit row's
  // `processed` silently disagrees with what the operator submitted (#947 AC3).
  const duplicates = [...new Set(input.ids.filter((id, at) => input.ids.indexOf(id) !== at))];
  if (ids.length === 0) throw new BadRequestError({ messageKey: "admin.provide_at_least_one_id" });
  if (ids.length > MAX_BULK_IDS)
    throw new BadRequestError({ messageKey: "admin.too_many_ids", params: { max: MAX_BULK_IDS } });

  const params = input.params ?? {};
  await def.parseParams?.(params);

  // AC3: a selection containing rows the actor may not see fails atomically,
  // before anything is written. It sits with the other pre-mutation guards
  // rather than in the per-record loop below, which is deliberately isolating.
  await assertSelectionVisible(resource, ids, actor.viewer, actor.organizationId);

  const ctx = {
    actorId: actor.id,
    organizationId: actor.organizationId,
    viewer: actor.viewer,
    capabilities: actor.capabilities,
  };
  // 🔴 F-296 — a rehearsal asks each record's own `check` and writes nothing: no
  // row, no audit entry, no summary to the operators. It reports the counts and
  // the per-record refusals (message and key) exactly as the real run would give
  // them, with one limit it cannot cross: each record is judged alone, so a
  // refusal decided under a lock or caused by an earlier id of the same batch
  // (the second of two administrators) only shows in the real run.
  if (input.dryRun) {
    const rehearsed: BulkResultItem[] = [];
    for (const id of ids) {
      rehearsed.push(await settleItem(resource, def.action, id, () => def.check(id, params, ctx)));
    }
    const ok = rehearsed.filter((r) => r.ok).length;
    return {
      resource,
      action: def.action,
      processed: ids.length,
      succeeded: ok,
      failed: rehearsed.length - ok,
      dryRun: true,
      results: rehearsed,
    };
  }

  const results: BulkResultItem[] = [];
  for (const id of ids) {
    results.push(await settleItem(resource, def.action, id, () => def.run(id, params, ctx)));
  }

  const succeeded = results.filter((r) => r.ok).length;
  const failed = results.length - succeeded;

  // 🔴 One summary audit for the batch, NAMING the records it touched (#947).
  //
  // The comment here used to read "(each record was audited by its delegate)",
  // and that was the justification for a row carrying counts, no ids and no
  // `targetId`. It was not true: no bulk handler calls `recordAudit`, all nine
  // delegate to services, and those services contain no audit calls either — in
  // this codebase the per-record row is written by the CONTROLLER, and the bulk
  // path does not go through one. Three leads closed, two of them in a batch,
  // left a log that could attribute exactly one.
  //
  // ## Ids in the summary rather than a row per record, and the cost
  //
  // A row per record would make the old comment true and is the wrong trade
  // here. `MAX_BULK_IDS` is 200, so the ids are bounded and a batch is one row
  // either way; the alternative multiplies the audit table by the batch size
  // for a mass mutation, which is the traffic-multiplication this codebase
  // already refuses on the read path. It would also have to decide what each
  // action's per-record row looks like, and the two paths do not agree today —
  // `POST /admin/entries/{id}/publish` writes NO row while the bulk publish
  // writes the summary, so "make them match" has no single answer to match to.
  //
  // What this row cannot do, said plainly: it records what changed, not what
  // the values were BEFORE. The single-record path does since #907 — a lead's
  // status row carries `{ from, to }` — and this one still does not: `run`
  // returns nothing, so the origin each delegate read under its lock stops
  // there.
  //
  // `applied` and `failures` are separate lists rather than one list with a
  // flag, because the question an auditor asks is "which ones actually
  // changed" — and a reader scanning a flag gets that wrong once and never
  // notices.
  await recordAudit({
    actorId: actor.id,
    action: `bulk.${resource}.${def.action}`,
    targetType: resource,
    metadata: {
      requested: input.ids.length,
      processed: ids.length,
      succeeded,
      failed,
      applied: results.filter((r) => r.ok).map((r) => r.id),
      failures: results.filter((r) => !r.ok).map((r) => ({ id: r.id, error: r.error ?? null })),
      ...(duplicates.length ? { duplicates } : {}),
    },
  });

  // D1: a single ops summary on a large batch or any partial failure.
  if (failed > 0 || ids.length >= OPS_SUMMARY_THRESHOLD) {
    await notify(
      "admin.bulk_action",
      {
        resource,
        action: def.action,
        processed: String(ids.length),
        succeeded: String(succeeded),
        failed: String(failed),
        actor: actor.id,
      },
      { dedupeKey: `bulk-${resource}-${def.action}-${Date.now()}` },
    );
  }

  return {
    resource,
    action: def.action,
    processed: ids.length,
    succeeded,
    failed,
    dryRun: false,
    results,
  };
}

/** The bulk actions the admin may run on a resource (for the bulk menu). */
export async function listBulkActions(
  actor: BulkActor,
  resource: string,
  locale: string = FALLBACK_LOCALE,
): Promise<BulkActionInfo[]> {
  assertResourceAllowed(resource, actor.capabilities);
  const states = await getFeatureStates();
  const defs = bulkActionsForAdmin(resource, [...actor.capabilities]).filter(
    (def) => !def.feature || states[def.feature] !== false,
  );
  return Promise.all(
    defs.map(async (def) => ({
      action: def.action,
      // The catalogue first, in the request's language (F-588); an action a
      // module adds without a catalogue entry keeps the label it declared.
      label: resolveMessage(`admin.bulk_label.${def.resource}.${def.action}`, locale, {
        fallback: def.label,
      }),
      params: await describedParams(def),
    })),
  );
}

async function describedParams(def: BulkActionDefinition): Promise<BulkParamInfo[] | null> {
  if (!def.params) return def.parseParams ? null : [];
  return Promise.all(
    def.params.map(async ({ values, ...param }) => ({
      ...param,
      values: values ? [...(await values())] : null,
    })),
  );
}
