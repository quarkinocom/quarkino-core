import { assertLifecycle, type PointLifecycle } from "../../modules/extension-point.js";
import { FORBIDDEN_PROPERTIES, shapeProblems, type SchemaNode } from "../../recipes/define.js";

/**
 * Domain events (M76 T76.3): a fact one unit states and others may react to,
 * without the emitter knowing who listens. The first rung of the override
 * ladder: a handler reacts after the fact and cannot change it.
 *
 * An **event** is defined by the unit that owns the fact, keyed
 * `<unit>.<subject>.<fact>`, with the schema of its payload. An emitter writes
 * it into the outbox in the transaction that makes the fact true (`emit`), so
 * an event exists exactly when its data committed, and a handler never sees
 * one whose data rolled back. A **handler** is contributed through
 * `contributes.eventHandlers` and run after the commit, by the worker, at
 * least once: it is given a delivery id, and must be idempotent by it.
 *
 * This is not `notify()`. A notification has an audience, channels, templates
 * and preferences; an event has a payload and reactions. A module that wants
 * to tell somebody about an event calls `notify()` in its handler.
 */

export interface DomainEvent<P = unknown> extends PointLifecycle {
  /** `<unit>.<subject>.<fact>`: the unit is the one that owns the fact. */
  readonly key: string;
  /** The version the event was first emitted in. */
  readonly since: string;
  readonly description: string;
  /**
   * 🔒 The payload: a closed object of ids and the minimum fields. Never a
   * secret and never a person's record; a handler reads what it needs by id,
   * through the owner's public entry, and so sees what it may see at that time.
   *
   * It is also what a webhook receiver is sent (#1246, `docs/webhooks.md`): a
   * contract with a stranger from `since`, published in the API document's
   * `webhooks` and held there by `spec:diff` as a response is. Narrowing it is
   * a breaking change once the event is `stable`.
   */
  readonly schema: SchemaNode;
  /**
   * On the domain bus only, never sent to a webhook (#182 C7): no subscription
   * may name it, no delivery is written for it, and the API document's
   * `webhooks` leaves it out. For a fact another event already publishes, so
   * each fact has one public event: `kernel.form.submitted` is the kernel's
   * copy of `engagement.form.submitted`, for a module that reacts to a form
   * without depending on engagement.
   */
  readonly internal?: true;
  /** Carries the payload's type to `emit` and `defineEventHandler`; never set. */
  readonly __payload?: P;
}

/** One delivery of one event to one handler. */
export interface EventDelivery {
  /**
   * Stable across retries and across a redelivery after a crash: the outbox
   * row and the handler. What a handler keys its effect on.
   */
  readonly id: string;
  readonly eventKey: string;
  /** When the emitter's transaction wrote the event. */
  readonly occurredAt: Date;
  /** 1 on the first try. */
  readonly attempt: number;
}

export interface EventHandler<P = unknown> {
  /** `<unit>.<name>`: the unit is the one that contributes the handler. */
  readonly key: string;
  /** The key of the event it reacts to. */
  readonly event: string;
  readonly description: string;
  /**
   * React to one delivery. It may run more than once for the same delivery
   * (`delivery.id`), and must leave one effect. A throw is retried with
   * backoff; what it returns is ignored: a handler cannot change the fact.
   */
  readonly handle: (payload: P, delivery: EventDelivery) => Promise<void>;
}

const EVENT_KEY = /^[a-z][a-z0-9_]*(?:\.[a-z][a-zA-Z0-9]*){2,}$/;
const HANDLER_KEY = /^[a-z][a-z0-9_]*\.[a-z][a-zA-Z0-9]*(?:\.[a-z][a-zA-Z0-9]*)*$/;
const SINCE = /^\d+\.\d+\.\d+$/;
const KEY_MAX = 100;

/** The unit an event's or a handler's key names as its owner. */
export const eventUnit = (key: string): string => key.slice(0, key.indexOf("."));

/**
 * 🔒 Property names no payload carries, whatever its schema says of them: a
 * credential, or the fields that make a row a person's record. An event names
 * the person by id. The contract test holds every composed event to the
 * personal columns of the privacy registry as well.
 */
export const NEVER_IN_A_PAYLOAD: ReadonlySet<string> = new Set([
  ...FORBIDDEN_PROPERTIES,
  "token",
  "secret",
  "otp",
  "email",
  "phone",
  "mobile",
  "firstname",
  "lastname",
  "fullname",
  "address",
  "ip",
  "ipaddress",
  "useragent",
]);

type Node = Record<string, unknown>;
const isNode = (value: unknown): value is Node =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Every property name the schema declares, at any depth. */
export function payloadProperties(schema: unknown, out: string[] = []): string[] {
  if (Array.isArray(schema)) {
    for (const item of schema) payloadProperties(item, out);
  } else if (isNode(schema)) {
    if (isNode(schema.properties)) out.push(...Object.keys(schema.properties));
    for (const value of Object.values(schema)) payloadProperties(value, out);
  }
  return out;
}

export function assertDomainEvent(event: DomainEvent): void {
  const name = `Domain event "${String(event?.key)}"`;
  if (typeof event?.key !== "string" || !EVENT_KEY.test(event.key) || event.key.length > KEY_MAX) {
    throw new Error(`${name}: its key must be <unit>.<subject>.<fact>, as commerce.order.placed.`);
  }
  if (typeof event.since !== "string" || !SINCE.test(event.since)) {
    throw new Error(`${name}: \`since\` must be the version it was first emitted in, as 1.0.0.`);
  }
  if (typeof event.description !== "string" || event.description.trim() === "") {
    throw new Error(`${name}: it must say, in words, which fact it states.`);
  }
  const schema = event.schema as Node | undefined;
  if (!isNode(schema) || schema.type !== "object") {
    throw new Error(`${name}: its payload's schema must be an object's.`);
  }
  // A contract, not a bag: closed objects, bounded strings and arrays, as a
  // recipe kind's data is held (K4).
  const problems = shapeProblems(schema);
  if (problems.length > 0) {
    throw new Error(`${name}: its payload's schema ${problems.join("; ")}.`);
  }
  const personal = payloadProperties(schema).find((property) =>
    NEVER_IN_A_PAYLOAD.has(property.toLowerCase()),
  );
  if (personal !== undefined) {
    throw new Error(
      `${name}: its payload declares "${personal}". A payload carries ids and the minimum ` +
        "fields, never a credential or a person's record; a handler reads what it needs by id.",
    );
  }
  assertLifecycle(name, event);
}

/** Whether a webhook may be sent the event: every event but an internal one. */
export const isPublishedEvent = (event: Pick<DomainEvent, "internal">): boolean =>
  event.internal !== true;

/** An event, checked where it is written. */
export function defineDomainEvent<P>(event: DomainEvent<P>): DomainEvent<P> {
  assertDomainEvent(event);
  return Object.freeze(event);
}

export function assertEventHandler(handler: EventHandler): void {
  const name = `Event handler "${String(handler?.key)}"`;
  if (
    typeof handler?.key !== "string" ||
    !HANDLER_KEY.test(handler.key) ||
    handler.key.length > KEY_MAX
  ) {
    throw new Error(`${name}: its key must be <unit>.<name>, as commerce.walletOnRegistration.`);
  }
  if (typeof handler.event !== "string" || !EVENT_KEY.test(handler.event)) {
    throw new Error(`${name}: \`event\` must be the key of the event it reacts to.`);
  }
  if (typeof handler.description !== "string" || handler.description.trim() === "") {
    throw new Error(`${name}: it must say, in words, what it does when the event arrives.`);
  }
  if (typeof handler.handle !== "function") {
    throw new Error(`${name}: it has no \`handle\`.`);
  }
}

/** A handler of `event`, typed by its payload and checked where it is written. */
export function defineEventHandler<P>(
  event: DomainEvent<P>,
  handler: Omit<EventHandler<P>, "event">,
): EventHandler {
  const defined = { ...handler, event: event.key } as EventHandler;
  assertEventHandler(defined);
  return Object.freeze(defined);
}
