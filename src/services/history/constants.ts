/**
 * The vocabulary the change history is addressed by (M37 T37.1a).
 *
 * Separate from the tracked-model registry (T37.1b) on purpose: the TABLE needs
 * this — the export section and the read endpoint both address a row by
 * `(targetType, targetId)` — and the registry that decides which FIELDS are
 * captured is a layer above it.
 */

/**
 * The target-type token stamped on every change record.
 *
 * Deliberately the same lower-snake vocabulary `AuditTargetType` already uses.
 * Two token sets for the same six nouns would mean an operator reading an audit
 * entry and a change record about one order could not tell they were about the
 * same thing.
 */
export const HistoryTargetType = {
  User: "user",
  Order: "order",
  Entry: "entry",
  Setting: "setting",
  RoleAssignment: "role_assignment",
  RoleCapability: "role_capability",
  ClaimItem: "claim_item",
  Subscription: "subscription",
  Address: "address",
  /** #20 D14 (D-012 C): an operator's replacement for one catalogue message. */
  MessageOverride: "message_override",
} as const;

export type HistoryTargetTypeValue = (typeof HistoryTargetType)[keyof typeof HistoryTargetType];

/**
 * The actor a change made outside any request is attributed to.
 *
 * A named sentinel rather than a null, because `change_records.actor_id` is NOT
 * NULL and that is the point: the precedent this generalises from had no actor
 * column at all, so it could answer "what" and never "who". A worker sweep is
 * not "nobody" — it is the system, and saying so is both honest and
 * distinguishable from a bug that lost the actor.
 *
 * It is not a `users` row and never becomes one: an id that could be signed in
 * as would be a back door, and `actor.ts` renders an unresolvable id as a
 * tombstone already.
 */
export const SYSTEM_ACTOR_ID = "system";

/**
 * The longest value a single field's before/after is stored at.
 *
 * A history row must not be able to be a megabyte. A long-text field edited in
 * a loop would otherwise make this table larger than the data it describes —
 * and this is already the table expected to be largest. Anything longer is
 * stored as a bounded prefix with `truncated` set, so a diff can say "the rest
 * is not here" rather than showing a cut value as if it were whole.
 */
export const MAX_RECORDED_VALUE_LENGTH = 2000;
