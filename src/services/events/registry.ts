import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";
import { composedDerived } from "../../modules/composed.js";
import { isPublishedEvent, type DomainEvent, type EventHandler } from "./define.js";

/**
 * The events and the handlers composed where this runs (M76 T76.3). The core
 * holds no list of either: an event is its unit's, and so is a handler.
 *
 * `every` is every unit the process knows, enabled or not: an event of a
 * module that is off is told apart from a key nobody declares, as a job's
 * name is (`job-handlers.ts`).
 */

interface Declared {
  readonly event: DomainEvent;
  readonly validate: ValidateFunction;
}

function compile(events: readonly DomainEvent[]): ReadonlyMap<string, Declared> {
  // One instance per composed list: a payload is validated on a hot path, so
  // each schema is compiled once, where the list is first read.
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  return new Map(
    events.map((event) => [event.key, { event, validate: ajv.compile(event.schema) }] as const),
  );
}

const EVENTS = composedDerived<DomainEvent, ReadonlyMap<string, Declared>>("domainEvents", compile);

const HANDLERS = composedDerived<EventHandler, ReadonlyMap<string, readonly EventHandler[]>>(
  "eventHandlers",
  (handlers) => {
    const byEvent = new Map<string, EventHandler[]>();
    for (const handler of handlers) {
      byEvent.set(handler.event, [...(byEvent.get(handler.event) ?? []), handler]);
    }
    return byEvent;
  },
);

/** The event composed here under `key`, with its payload's validator, or undefined. */
export function declaredEvent(key: string): Declared | undefined {
  return EVENTS().get(key);
}

/** Every event composed here, in composition order: what a webhook can be subscribed to. */
export function declaredEvents(): readonly DomainEvent[] {
  return [...EVENTS().values()].map((declared) => declared.event);
}

/**
 * The events composed here that a webhook may be sent, in composition order:
 * every one but an internal one (`DomainEvent.internal`).
 */
export function publishedEvents(): readonly DomainEvent[] {
  return declaredEvents().filter(isPublishedEvent);
}

/** The event composed here under `key`, when a webhook may be sent it; else undefined. */
export function publishedEvent(key: string): Declared | undefined {
  const declared = declaredEvent(key);
  return declared && isPublishedEvent(declared.event) ? declared : undefined;
}

/** Whether a unit the process knows, enabled or not, declares `key`. */
export function knownEvent(key: string): boolean {
  return EVENTS.every.has(key);
}

/** The handlers of `eventKey` the enabled units contribute, in composition order. */
export function handlersOf(eventKey: string): readonly EventHandler[] {
  return HANDLERS().get(eventKey) ?? [];
}

/** The enabled handler `key` of `eventKey`, or undefined. */
export function handlerOf(eventKey: string, key: string): EventHandler | undefined {
  return handlersOf(eventKey).find((handler) => handler.key === key);
}

/** Whether a unit the process knows, enabled or not, contributes the handler. */
export function knownHandler(eventKey: string, key: string): boolean {
  return (HANDLERS.every.get(eventKey) ?? []).some((handler) => handler.key === key);
}
