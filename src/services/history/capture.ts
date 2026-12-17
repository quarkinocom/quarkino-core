import { randomUUID } from "node:crypto";
import type { Prisma } from "../../generated/prisma/client.js";
import {
  currentActor,
  currentBatchId,
  currentImpersonatorId,
  storedActorKind,
} from "../../lib/request-context.js";
import { MAX_RECORDED_VALUE_LENGTH, SYSTEM_ACTOR_ID } from "./constants.js";
import { trackedModels, isTrackedType, type TrackedType } from "./registry.js";

/**
 * Capturing a change (M37 T37.1b).
 *
 * ## Why this is a helper the writers call, and not a Prisma extension
 *
 * A client extension was the obvious design — it captures automatically, so a
 * new endpoint cannot forget — and it was rejected on evidence rather than
 * taste. Inside a `query` extension, `Prisma.getExtensionContext(this)` returns
 * the model delegate, which has neither a `changeRecord` delegate nor
 * `$transaction`. There is no way to reach the client the operation is running
 * on, so an extension can only write the history row through the OUTER client —
 * outside the caller's transaction.
 *
 * For an evidence table that is the wrong failure. A mutation that succeeds and
 * is then rolled back would leave a history row describing a change that never
 * happened, and a history containing changes that did not occur is worse than
 * one missing an entry: it cannot be falsified by looking at the data. So the
 * capture takes the caller's client — `tx` inside a transaction, `prisma`
 * outside one — and the history row lives or dies with the change it describes.
 *
 * The property the extension would have bought is bought instead by
 * `test/endpoint/_meta/history-writes.test.ts`, on the `role-writes.test.ts`
 * precedent: a write to a tracked model from a module that does not capture
 * fails the suite, naming the file and the line. Enforced mechanically rather
 * than remembered — which is what "cannot forget" actually requires.
 */

/** The Prisma surface a capture needs — satisfied by the client and by a transaction. */
type Client = Pick<Prisma.TransactionClient, "changeRecord" | "changeField">;

export type CaptureOperation = "CREATE" | "UPDATE" | "DELETE" | "RESTORE";

export interface CaptureInput {
  /** The row before the write, or null for a create. */
  readonly before: Record<string, unknown> | null;
  /** The row after the write, or null for a delete. */
  readonly after: Record<string, unknown> | null;
  /** Overrides the operation inferred from `before`/`after` — a restore looks like an update. */
  readonly operation?: CaptureOperation;
}

/** One field's before/after, already reduced to what may be stored. */
interface CapturedField {
  field: string;
  oldValue: string | null;
  newValue: string | null;
  valuesRecorded: boolean;
  truncated: boolean;
}

/**
 * Render a value for storage.
 *
 * Text, deliberately, rather than JSON columns: a change to `totalCents` should
 * be greppable and comparable as `128000`, and burying it in a JSON document
 * would repeat the serialized-blob mistake one level down.
 */
function render(value: unknown): { text: string | null; truncated: boolean } {
  if (value === null || value === undefined) return { text: null, truncated: false };
  // Each branch narrows explicitly rather than falling through to `String()`:
  // an unnarrowed `unknown` reaching it would stringify an object as
  // "[object Object]", which is a history row that records nothing.
  const raw =
    value instanceof Date
      ? value.toISOString()
      : typeof value === "string"
        ? value
        : typeof value === "number" || typeof value === "boolean" || typeof value === "bigint"
          ? String(value)
          : JSON.stringify(value);
  if (raw === undefined) return { text: null, truncated: false };
  if (raw.length <= MAX_RECORDED_VALUE_LENGTH) return { text: raw, truncated: false };
  return { text: raw.slice(0, MAX_RECORDED_VALUE_LENGTH), truncated: true };
}

/** Did this field actually change? Compared on the rendered form, so a Date equals its own value. */
function changed(before: unknown, after: unknown): boolean {
  return render(before).text !== render(after).text;
}

/**
 * The fields worth recording for one write.
 *
 * Only the tracked ones, only the ones that actually changed (AC1), never an
 * excluded one (AC4), and values only where the sensitivity allows them.
 */
export function diffFields(
  type: TrackedType,
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
): CapturedField[] {
  const definition = trackedModels()[type];
  const out: CapturedField[] = [];
  const row = after ?? before;
  const withheld: readonly string[] = row ? (definition.withheldFor?.(row) ?? []) : [];

  for (const [field, sensitivity] of Object.entries(definition.fields)) {
    // Defensive, not decorative: `excluded` wins over `fields` so that adding a
    // secret to the tracked map by mistake still records nothing.
    if (field in definition.excluded) continue;

    const oldRaw = before?.[field] ?? null;
    const newRaw = after?.[field] ?? null;
    if (!changed(oldRaw, newRaw)) continue;

    if (sensitivity === "changed" || withheld.includes(field)) {
      out.push({ field, oldValue: null, newValue: null, valuesRecorded: false, truncated: false });
      continue;
    }
    const rendered = { old: render(oldRaw), new: render(newRaw) };
    out.push({
      field,
      oldValue: rendered.old.text,
      newValue: rendered.new.text,
      valuesRecorded: true,
      truncated: rendered.old.truncated || rendered.new.truncated,
    });
  }
  return out;
}

/** Who this change is attributed to, and who is answerable for it. */
function attribution(): {
  actorId: string;
  actorKind: CaptureActorKind;
  impersonatorId: string | null;
} {
  const impersonatorId = currentImpersonatorId() ?? null;
  const actor = currentActor();
  // No actor in context is a worker, a sweep or a seed — genuinely the system,
  // and said so rather than left null (AC5). `change_records.actor_id` is NOT
  // NULL, so this is the only thing standing between a background job and a
  // failed insert.
  if (!actor) {
    return { actorId: SYSTEM_ACTOR_ID, actorKind: "SYSTEM", impersonatorId };
  }
  return { actorId: actor.id, actorKind: storedActorKind(actor.kind), impersonatorId };
}

type CaptureActorKind = "ADMIN" | "CUSTOMER" | "SYSTEM" | "IMPERSONATED";

function inferOperation(input: CaptureInput): CaptureOperation {
  if (input.operation) return input.operation;
  if (!input.before) return "CREATE";
  if (!input.after) return "DELETE";
  return "UPDATE";
}

/**
 * Record one save of one tracked record.
 *
 * A no-op when nothing tracked changed, which is the common case and is why
 * this is cheap to call from a repository that updates one column.
 */
export async function captureChange(
  client: Client,
  type: string,
  input: CaptureInput,
): Promise<void> {
  if (!isTrackedType(type)) return; // Tracking is opt-in (AC2).
  await captureChanges(client, type, [input]);
}

/**
 * Record many saves of one tracked model, as one batch.
 *
 * Two statements regardless of how many rows, because the path that matters is
 * the bulk one: a per-row `create` with nested fields would make a 500-row bulk
 * action a thousand round trips, and AC6 asks for that to be measured rather
 * than hoped for. `createMany` cannot return generated ids, so the record ids
 * are minted here — the same thing `notify.ts` and the wallet repository do.
 */
export async function captureChanges(
  client: Client,
  type: string,
  inputs: readonly CaptureInput[],
): Promise<void> {
  if (!isTrackedType(type) || inputs.length === 0) return;

  const definition = trackedModels()[type];
  const { actorId, actorKind, impersonatorId } = attribution();
  // One batch per REQUEST, not per call: an order and its lines updated in one
  // save share it, so the history reads as one event (AC3).
  const batchId = currentBatchId(() => randomUUID());

  const records: {
    id: string;
    batchId: string;
    targetType: string;
    targetId: string;
    operation: CaptureOperation;
    actorId: string;
    actorKind: CaptureActorKind;
    impersonatorId: string | null;
  }[] = [];
  const fields: (CapturedField & { changeRecordId: string })[] = [];

  for (const input of inputs) {
    const captured = diffFields(type, input.before, input.after);
    // Nothing tracked changed. A record with no fields would be a row saying
    // "something happened" without saying what, which is the noise this design
    // exists to avoid.
    if (captured.length === 0) continue;

    const row = input.after ?? input.before;
    if (!row) continue;

    const id = randomUUID();
    records.push({
      id,
      batchId,
      targetType: type,
      targetId: definition.identify(row),
      operation: inferOperation(input),
      actorId,
      actorKind,
      impersonatorId,
    });
    for (const field of captured) fields.push({ ...field, changeRecordId: id });
  }

  if (records.length === 0) return;
  await client.changeRecord.createMany({ data: records });
  await client.changeField.createMany({ data: fields });
}
