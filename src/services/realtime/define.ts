import { assertLifecycle, type PointLifecycle } from "../../modules/extension-point.js";
import { shapeProblems, type SchemaNode } from "../../recipes/define.js";
import { NEVER_IN_A_PAYLOAD, payloadProperties } from "../events/define.js";
import type { StreamPrincipal } from "./principals.js";

/**
 * A kind of stream a unit declares (M81 T81.2, D81.1).
 *
 * A **kind** fixes who may subscribe, which events exist and their shapes, how
 * much is kept for a reader who comes back, and what happens to one that cannot
 * keep up. A **topic** is one stream of a kind, `<kind>:<id>`. Nothing is
 * published on a topic whose kind no unit declared, and nothing is published
 * that the kind's schema does not describe: what reaches a client's screen is a
 * contract, as a domain event's payload is.
 */

/** Who is asking to read a topic. */
export interface StreamSubject {
  /** Null: nobody is signed in, or the subject is a principal. */
  readonly userId: string | null;
  readonly sessionId: string | null;
  readonly isOperator: boolean;
  can(capability: string): boolean;
  /**
   * Somebody who is not a user, admitted by a module's ticket (D-011 K3): the
   * helpdesk widget's visitor. Null for a person and for nobody. A principal
   * has no user id, no session and no capability.
   */
  readonly principal: StreamPrincipal | null;
}

export type StreamAudience =
  /** The topic's id is a user id, and only that person reads it. Never a principal. */
  | { readonly type: "owner" }
  /** The module answers, per topic. Asked at subscribe and again at every recheck. */
  | {
      readonly type: "authorize";
      authorize(subject: StreamSubject, topicId: string): Promise<boolean>;
    }
  /** Operators holding a capability. Never a principal. */
  | { readonly type: "capability"; readonly capability: string }
  /** Anybody, signed in or not. */
  | { readonly type: "public" };

interface StreamKindBase extends PointLifecycle {
  /** `<unit>.<subject>`: the unit owns it. */
  readonly key: string;
  readonly since: string;
  readonly description: string;
  readonly audience: StreamAudience;
  /** Every event name the kind may carry, with the JSON schema of its data (closed, bounded). */
  readonly events: Readonly<Record<string, SchemaNode>>;
  /** The feature that switches the kind off. */
  readonly feature?: string;
}

/** A kind whose events are kept in a log: a reader who comes back is handed what it missed. */
export interface StreamKind extends StreamKindBase {
  /** Absent is `logged`. */
  readonly delivery?: "logged";
  /** Names after which a topic is closed: a later publish is refused, readers are told and let go. */
  readonly terminal: readonly string[];
  /** How much of a topic is kept for a reader who comes back. Both are ceilings. */
  readonly retention: { readonly maxEvents: number; readonly ttlSeconds: number };
  /**
   * A reader that cannot keep up: `disconnect` (it resumes from its cursor;
   * nothing is lost while the log reaches back) or `drop_oldest` (for a kind
   * where only the latest matters).
   */
  readonly slowConsumer: "disconnect" | "drop_oldest";
  /** One event name whose queued neighbours may be joined into one: text arriving in pieces. */
  readonly coalesce?: {
    readonly event: string;
    merge(earlier: unknown, later: unknown): unknown;
  };
}

/**
 * A kind whose events are said to whoever is connected now, and to nobody
 * else (#181 B4, D-011): somebody typing, a presence. Nothing is written to the
 * log, so nothing is replayed to a reader who comes back, an event carries
 * offset 0, and a reader that cannot keep up loses live events, never its
 * connection for them. What a reader must not miss is a logged kind's.
 */
export interface LiveStreamKind extends StreamKindBase {
  readonly delivery: "live";
  /** A live topic never ends: there is no log to close. */
  readonly terminal?: readonly [];
  /** Ignored, and may be omitted: nothing is kept, so there is nothing to bound. */
  readonly retention?: { readonly maxEvents: number; readonly ttlSeconds: number };
  /** A live event that finds the reader's queue waiting is dropped on arrival. */
  readonly slowConsumer?: "drop_oldest";
  readonly coalesce?: undefined;
}

/** Either kind: what a unit contributes, and what the layer reads. */
export type AnyStreamKind = StreamKind | LiveStreamKind;

/** Whether a kind's events are said to whoever is connected, and kept nowhere. */
export const isLiveKind = (kind: AnyStreamKind): kind is LiveStreamKind => kind.delivery === "live";

const KIND_KEY = /^[a-z][a-z0-9_]*\.[a-z][a-zA-Z0-9]*(?:\.[a-z][a-zA-Z0-9]*)*$/;
/** An event's name. `rt.*` is the layer's own, so a name has no dot. */
const EVENT_NAME = /^[a-z][a-zA-Z0-9_]{0,39}$/;
const SINCE = /^\d+\.\d+\.\d+$/;
const KEY_MAX = 80;
const AUDIENCES = ["owner", "authorize", "capability", "public"];

export const RETENTION_LIMITS = Object.freeze({
  maxEvents: { min: 1, max: 10_000 },
  ttlSeconds: { min: 10, max: 86_400 },
});

/** The unit a kind's key names as its owner. */
export const streamKindUnit = (key: string): string => key.slice(0, key.indexOf("."));

type Node = Record<string, unknown>;
const isNode = (value: unknown): value is Node =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const within = (value: unknown, limits: { min: number; max: number }): boolean =>
  Number.isInteger(value) && (value as number) >= limits.min && (value as number) <= limits.max;

function assertLogged(name: string, kind: StreamKind, names: readonly string[]): void {
  if (!Array.isArray(kind.terminal)) {
    throw new Error(
      `${name}: \`terminal\` is a list of event names, empty for a topic that never ends.`,
    );
  }
  for (const terminal of kind.terminal as readonly string[]) {
    if (!names.includes(terminal)) {
      throw new Error(`${name}: its terminal event "${terminal}" is not one it declares.`);
    }
  }

  const retention = kind.retention as { maxEvents?: unknown; ttlSeconds?: unknown } | undefined;
  if (
    !isNode(retention) ||
    !within(retention.maxEvents, RETENTION_LIMITS.maxEvents) ||
    !within(retention.ttlSeconds, RETENTION_LIMITS.ttlSeconds)
  ) {
    throw new Error(
      `${name}: it keeps between ${RETENTION_LIMITS.maxEvents.min} and ` +
        `${RETENTION_LIMITS.maxEvents.max} events (\`retention.maxEvents\`), for between ` +
        `${RETENTION_LIMITS.ttlSeconds.min} and ${RETENTION_LIMITS.ttlSeconds.max} seconds ` +
        "(`retention.ttlSeconds`).",
    );
  }
  if (kind.slowConsumer !== "disconnect" && kind.slowConsumer !== "drop_oldest") {
    throw new Error(`${name}: \`slowConsumer\` is "disconnect" or "drop_oldest".`);
  }
  if (kind.coalesce !== undefined) {
    if (!names.includes(kind.coalesce.event) || typeof kind.coalesce.merge !== "function") {
      throw new Error(
        `${name}: \`coalesce\` names one event it declares, and how two of them become one.`,
      );
    }
    if (kind.terminal.includes(kind.coalesce.event)) {
      throw new Error(`${name}: a terminal event is never joined with another.`);
    }
  }
}

/**
 * A live kind keeps nothing: what only a log gives (an end, a join) it does not
 * declare. A `retention` is ignored, as the architecture allows (§5.2).
 */
function assertLive(name: string, kind: LiveStreamKind): void {
  const loose = kind as {
    terminal?: unknown;
    slowConsumer?: unknown;
    coalesce?: unknown;
  };
  if (
    loose.terminal !== undefined &&
    !(Array.isArray(loose.terminal) && loose.terminal.length === 0)
  ) {
    throw new Error(
      `${name}: a live kind declares no \`terminal\` event. Nothing is kept, so there is no end ` +
        "to tell a reader who comes back; a stream that ends is a logged kind.",
    );
  }
  if (loose.coalesce !== undefined) {
    throw new Error(
      `${name}: a live kind declares no \`coalesce\`. A live event that cannot be written at ` +
        "once is dropped, so there is no queue of them to join.",
    );
  }
  if (loose.slowConsumer !== undefined && loose.slowConsumer !== "drop_oldest") {
    throw new Error(
      `${name}: a live kind's reader that cannot keep up loses live events, never its ` +
        'connection: `slowConsumer` is omitted, or "drop_oldest".',
    );
  }
}

export function assertStreamKind(kind: AnyStreamKind): void {
  const name = `Stream kind "${String(kind?.key)}"`;
  if (typeof kind?.key !== "string" || !KIND_KEY.test(kind.key) || kind.key.length > KEY_MAX) {
    throw new Error(`${name}: its key must be <unit>.<subject>, as assistant.reply.`);
  }
  if (typeof kind.since !== "string" || !SINCE.test(kind.since)) {
    throw new Error(`${name}: \`since\` must be the version it was first offered in, as 2.0.0.`);
  }
  if (typeof kind.description !== "string" || kind.description.trim() === "") {
    throw new Error(`${name}: it must say, in words, what a reader of it is told.`);
  }

  const audience = kind.audience as { type?: unknown; authorize?: unknown; capability?: unknown };
  if (!isNode(audience) || !AUDIENCES.includes(String(audience.type))) {
    throw new Error(`${name}: its audience is one of ${AUDIENCES.join(", ")}.`);
  }
  if (audience.type === "authorize" && typeof audience.authorize !== "function") {
    throw new Error(`${name}: an \`authorize\` audience has a function that answers per topic.`);
  }
  if (
    audience.type === "capability" &&
    (typeof audience.capability !== "string" || audience.capability === "")
  ) {
    throw new Error(`${name}: a \`capability\` audience names the capability.`);
  }

  const names = isNode(kind.events) ? Object.keys(kind.events) : [];
  if (names.length === 0) {
    throw new Error(`${name}: it declares no event. A kind names every event it may carry.`);
  }
  for (const eventName of names) {
    const event = `${name}, event "${eventName}"`;
    if (!EVENT_NAME.test(eventName)) {
      throw new Error(
        `${event}: a name is a word, as delta or done. Names with a dot are the layer's own.`,
      );
    }
    const schema: unknown = kind.events[eventName];
    if (!isNode(schema) || schema.type !== "object") {
      throw new Error(`${event}: its data's schema must be an object's.`);
    }
    const problems = shapeProblems(schema);
    if (problems.length > 0) throw new Error(`${event}: its data's schema ${problems.join("; ")}.`);
    // 🔒 What anybody may read carries no credential and nobody's record. A
    // kind read by one person, or by whoever its module lets in, may carry that
    // person's own text; one read by everybody may not carry anybody's.
    if (audience.type === "public") {
      const personal = payloadProperties(schema).find((property) =>
        NEVER_IN_A_PAYLOAD.has(property.toLowerCase()),
      );
      if (personal !== undefined) {
        throw new Error(
          `${event}: its data declares "${personal}", and the kind is public. What anybody ` +
            "may read carries ids and the minimum fields, never a credential or a person's record.",
        );
      }
    }
  }

  const delivery: unknown = (kind as { delivery?: unknown }).delivery;
  if (delivery !== undefined && delivery !== "logged" && delivery !== "live") {
    throw new Error(`${name}: \`delivery\` is "logged" (the default) or "live".`);
  }
  if (delivery === "live") assertLive(name, kind as LiveStreamKind);
  else assertLogged(name, kind as StreamKind, names);
  if (kind.feature !== undefined && (typeof kind.feature !== "string" || kind.feature === "")) {
    throw new Error(`${name}: \`feature\` is the key of the feature that switches it off.`);
  }
  assertLifecycle(name, kind);
}

export function defineStreamKind(kind: StreamKind): StreamKind;
export function defineStreamKind(kind: LiveStreamKind): LiveStreamKind;
export function defineStreamKind(kind: AnyStreamKind): AnyStreamKind {
  assertStreamKind(kind);
  return Object.freeze(kind);
}
