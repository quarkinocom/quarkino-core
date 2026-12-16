import type { Capability } from "../authz/capabilities.js";

/**
 * What may happen to a record, declared per target type (M37 T37.2a).
 *
 * A timeline of free strings is a vocabulary nobody can render and nobody can
 * filter, and it is how one event ends up spelled three ways. So a node's
 * `kind` and `type` are declared here and an undeclared one is refused at the
 * write (AC1).
 *
 * The `kind`/`type` split is the precedent's `class`/`type`, kept because it
 * earns its place: `kind` groups a family of events, `type` names the one that
 * happened. A panel groups by the first and labels by the second.
 */
export interface TimelineKindDefinition {
  /** The family — `review`, `fulfilment`, `moderation`. */
  readonly kind: string;
  /** The event within it — `requested`, `approved`. */
  readonly type: string;
  /**
   * May a person attest to this node?
   *
   * Some milestones are CLAIMED and then verified, and both facts matter.
   * Default false: confirmation is a claim of responsibility, so it is opt-in
   * per node type rather than a property every node quietly has.
   */
  readonly confirmable?: boolean;
  /** The catalog key for the node's human label. */
  readonly labelKey: string;
}

export interface TimelineTargetDefinition {
  /**
   * The capabilities that may READ this target's timeline — any one of them.
   *
   * 🔴 A LIST since wave 2 (#1048), and the reason is the field below it. This
   * was a single capability, and for `order` and `case` it was the coarse one:
   * `orders:manage`, which grants `orders.process` — the confirm permission.
   * So the confirm gate could only ever refuse a caller `assertMayRead` had
   * already refused eleven lines earlier. A gate with an empty refusal set,
   * guarding a separation the comment below declares deliberate.
   *
   * The narrow tier fixed the vocabulary half — `orders:author` grants the
   * order verbs without `process` — but this gate reads the capability set by
   * LITERAL MEMBERSHIP, so a narrower capability did not get past it either.
   * Naming both is the additive fix: no existing reader changes, and the
   * narrow one can now look without being able to vouch.
   */
  readonly readCapabilities: readonly Capability[];
  /**
   * The permission required to CONFIRM one of its nodes.
   *
   * Deliberately a separate declaration from `readCapabilities`: confirming is
   * a claim of responsibility, not a side effect of being able to look. It is
   * expressed in the M33 permission vocabulary (`<resource>.<verb>`) because
   * that is the one that can express "may act on" separately from "may read",
   * which the coarse capability set cannot.
   */
  readonly confirmPermission: string;
  /**
   * An existing table this target's history already lives in, read through an
   * adapter rather than migrated (D37.4).
   */
  readonly adapter?: "order_event" | "case_event";
  readonly kinds: readonly TimelineKindDefinition[];
}

export const TIMELINE_TARGETS = {
  order: {
    readCapabilities: ["orders:manage", "orders:author"],
    confirmPermission: "orders.process",
    // `order_events` stays where it is, with its writers and its tests. The
    // timeline reads it (D37.4) — rewriting the most business-critical path in
    // the system to fit a general shape is a large, unrequested risk.
    adapter: "order_event",
    kinds: [
      {
        kind: "fulfilment",
        type: "packed",
        confirmable: true,
        labelKey: "timeline.order.fulfilment.packed",
      },
      {
        kind: "fulfilment",
        type: "handed_to_courier",
        confirmable: true,
        labelKey: "timeline.order.fulfilment.handed_to_courier",
      },
      { kind: "note", type: "recorded", labelKey: "timeline.order.note.recorded" },
    ],
  },
  case: {
    readCapabilities: ["cases:manage", "cases:author"],
    confirmPermission: "cases.process",
    adapter: "case_event",
    kinds: [
      {
        kind: "review",
        type: "documents_received",
        confirmable: true,
        labelKey: "timeline.case.review.documents_received",
      },
      { kind: "note", type: "recorded", labelKey: "timeline.case.note.recorded" },
    ],
  },
  // The second owner type, and the point of it: proving the mechanism
  // generalises needs no timeline-specific code beyond this declaration
  // (T37.2a). An entry has no adapter — nothing was recording these before.
  entry: {
    readCapabilities: ["content:manage", "content:author"],
    // `content.*.publish`, not `content_types.publish` (#1047).
    //
    // The catalogue declares `content_types` as CRUD plus config, permit,
    // export and report — there is no `publish` verb on it, and `expandAlias`
    // intersects an alias with what the resource DECLARES, so no capability
    // could ever mint that permission. `permissionGranted` was therefore false
    // for every actor: nobody could confirm an entry timeline node, the install
    // tier included. #691's shape exactly, in a registry rather than a route.
    //
    // And the resource was wrong quite apart from being unreachable. A node on
    // an ENTRY's timeline is an attestation about that entry; `content_types`
    // is the resource for the type DEFINITIONS — fields, not articles.
    // `content.*.publish` is the permission the entry publish routes already
    // declare, which makes attesting to an entry the same right as deciding
    // what the public sees of it.
    confirmPermission: "content.*.publish",
    kinds: [
      {
        kind: "review",
        type: "requested",
        labelKey: "timeline.entry.review.requested",
      },
      {
        kind: "review",
        type: "approved",
        confirmable: true,
        labelKey: "timeline.entry.review.approved",
      },
      { kind: "note", type: "recorded", labelKey: "timeline.entry.note.recorded" },
    ],
  },
} as const satisfies Record<string, TimelineTargetDefinition>;

export type TimelineTarget = keyof typeof TIMELINE_TARGETS;

export const TIMELINE_TARGET_TYPES: readonly TimelineTarget[] = Object.keys(
  TIMELINE_TARGETS,
) as TimelineTarget[];

export function isTimelineTarget(value: string): value is TimelineTarget {
  return Object.prototype.hasOwnProperty.call(TIMELINE_TARGETS, value);
}

/** The declaration for one node kind, or undefined when it was never declared. */
export function timelineKind(
  targetType: TimelineTarget,
  kind: string,
  type: string,
): TimelineKindDefinition | undefined {
  return TIMELINE_TARGETS[targetType].kinds.find((k) => k.kind === kind && k.type === type);
}
