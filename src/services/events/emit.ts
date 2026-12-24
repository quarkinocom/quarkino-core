import type { Prisma } from "../../generated/prisma/client.js";
import type { DomainEvent } from "./define.js";
import { declaredEvent, knownEvent } from "./registry.js";

/**
 * State a fact (M76 T76.3): write `event` into the outbox through `tx`, the
 * transaction that makes the fact true. The row commits or rolls back with the
 * data it describes, and nothing is delivered before the commit: the
 * dispatcher reads only what committed.
 *
 * - A payload its event's schema refuses throws, and so fails the emitter's
 *   transaction: an event is a contract, not a bag (AC4).
 * - An event whose unit is known and off is not emitted, and says nothing: a
 *   module that is off is indistinguishable from one never installed (AC5).
 * - An event no unit known here declares throws: that is a mistake in the
 *   emitter, never a state of the instance.
 */
export async function emit<P>(
  tx: Prisma.TransactionClient,
  event: DomainEvent<P>,
  payload: P,
): Promise<void> {
  if (!checked(event, payload)) return;
  await tx.domainEventOutbox.create({
    data: { eventKey: event.key, payload: payload as Prisma.InputJsonValue },
  });
}

/**
 * The event's declaration, after the payload is held to it; false when its unit
 * is known and off, which states nothing. Throws as {@link emit} describes.
 */
function checked<P>(event: DomainEvent<P>, payload: P): boolean {
  const declared = declaredEvent(event.key);
  if (!declared) {
    if (knownEvent(event.key)) return false;
    throw new Error(
      `The domain event "${event.key}" is declared by no unit this process knows. Contribute ` +
        "it through `contributes.domainEvents` of the unit that owns the fact.",
    );
  }
  if (!declared.validate(payload)) {
    const problems = (declared.validate.errors ?? [])
      .map((error) => `${error.instancePath || "/"} ${error.message ?? "is invalid"}`)
      .join("; ");
    throw new Error(`The payload of "${event.key}" is not what its schema describes: ${problems}.`);
  }
  return true;
}

/**
 * State a fact that later writes of the same subject fold into while it waits:
 * when the outbox holds an event of this key for the same `subject` that the
 * dispatcher has not claimed, `combine` merges the new payload into it, and no
 * second row is written. A product priced in ten currencies by one import is
 * then one event, whether the import commits once or row by row.
 *
 * Safe against the dispatcher: it claims rows `FOR UPDATE SKIP LOCKED` and
 * stamps them in the same transaction. The row is read here `FOR UPDATE`, so
 * either this transaction holds it (and the dispatcher skips it until this
 * commits) or it waits for the dispatcher's commit, after which the row is
 * stamped, no longer matches, and a new one is written.
 */
export async function emitMerged<P>(
  tx: Prisma.TransactionClient,
  event: DomainEvent<P>,
  payload: P,
  merge: { subject: keyof P & string; combine: (waiting: P, next: P) => P },
): Promise<void> {
  if (!checked(event, payload)) return;
  const subject = String(payload[merge.subject]);
  const [waiting] = await tx.$queryRaw<{ id: string; payload: P }[]>`
    SELECT id, payload
      FROM domain_event_outbox
     WHERE dispatched_at IS NULL
       AND event_key = ${event.key}
       AND payload->>${merge.subject} = ${subject}
     ORDER BY occurred_at, id
     LIMIT 1
       FOR UPDATE`;
  if (!waiting) {
    await tx.domainEventOutbox.create({
      data: { eventKey: event.key, payload: payload as Prisma.InputJsonValue },
    });
    return;
  }
  const combined = merge.combine(waiting.payload, payload);
  checked(event, combined);
  await tx.domainEventOutbox.update({
    where: { id: waiting.id },
    data: { payload: combined as Prisma.InputJsonValue },
  });
}
