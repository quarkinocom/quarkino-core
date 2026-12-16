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
  const declared = declaredEvent(event.key);
  if (!declared) {
    if (knownEvent(event.key)) return;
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
  await tx.domainEventOutbox.create({
    data: { eventKey: event.key, payload: payload as Prisma.InputJsonValue },
  });
}
