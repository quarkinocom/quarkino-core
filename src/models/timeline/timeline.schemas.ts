import { actorSchema, OPEN_REASON, openValue } from "../common.schemas.js";

/** JSON schemas for the admin timeline API (M37 T37.2). */

export const timelineNodeSchema = {
  type: "object",
  required: ["id", "source", "kind", "type", "label", "occurredAt", "confirmable", "confirmedAt"],
  properties: {
    id: { type: "string" },
    /** `node` for a declared row; the adapter's name for one borrowed from an existing table. */
    source: { type: "string", enum: ["node", "order_event", "case_event"] },
    kind: { type: "string" },
    type: { type: "string" },
    label: { type: "string" },
    occurredAt: { type: "string", format: "date-time" },
    actorId: { type: ["string", "null"] },
    actor: actorSchema,
    /**
     * Declared as an OPEN schema — `{}` — and the spelling was measured, not chosen (#949).
     *
     * 🔴 The union it replaces (`type: ["object","array","string","number","boolean","null"]`)
     * declares everything and serialises NOTHING: fast-json-stringify emits `{}` for an object
     * value and for an array, and passes scalars through. So the one shape this column exists to
     * carry was the one shape that never arrived.
     *
     * The obvious repair — `{ type: "object", additionalProperties: true }`, the idiom one module
     * over — is wrong here, and the measurement is why:
     *
     * | value                  | union (before) | `object` + `additionalProperties` | `{}` |
     * | ---------------------- | -------------- | --------------------------------- | ---- |
     * | `{ field, version }`   | `{}`           | faithful                          | faithful |
     * | `null`                 | `null`         | **`{}`**                          | `null` |
     * | `[1, 2]`               | `{}`           | **`{"0":1,"1":2}`**               | `[1, 2]` |
     * | `"text"`               | `"text"`       | **`{"0":"t","1":"e",…}`**         | `"text"` |
     *
     * `{ type: ["object","null"], additionalProperties: true }` is worse still: it THROWS on a
     * scalar, which is a 500 raised after the handler has returned.
     *
     * So `{}` — the only spelling that round-trips every JSON value this column may hold. It is
     * deliberately the shape #922 counts as unfiltered, and that is the trade: a bag whose
     * contents are decided by its writers cannot be declared, and emptying it is worse than
     * passing it through. `openValue` keeps the spelling and puts the trade in the published
     * document (#1096), where this comment could not.
     */
    payload: openValue(OPEN_REASON.eventPayload),
    /**
     * What KIND of actor wrote this (#1049).
     *
     * 🔴 A system-written node stores `actorKind: "SYSTEM"` and a sentinel
     * `actorId` with no account behind it, and this field did not exist — so
     * every panel rendering an automated step showed the erasure wording for
     * work no person ever did. It is the same argument the `confirmable` pair
     * below is written from, which was applied to one pair of fields and not
     * the adjacent one; the change history, whose addressing this surface
     * copied, has published it since M37.
     *
     * `null` only on a BORROWED node whose source table records an actor id
     * and not a kind — see `TimelineNodeDTO`.
     */
    actorKind: {
      type: ["string", "null"],
      enum: ["ADMIN", "CUSTOMER", "SYSTEM", "IMPERSONATED", null],
    },
    // Both explicit: a client that inferred "unconfirmed" from a null date
    // could not tell it apart from a node that is not confirmable at all.
    confirmable: { type: "boolean" },
    confirmedAt: { type: ["string", "null"], format: "date-time" },
    confirmedById: { type: ["string", "null"] },
    confirmedBy: actorSchema,
  },
} as const;

export const timelineParamsSchema = {
  type: "object",
  required: ["targetType", "targetId"],
  properties: {
    targetType: { type: "string", examples: ["order", "case", "entry"] },
    targetId: { type: "string", minLength: 1, maxLength: 200 },
  },
  additionalProperties: false,
} as const;

export const timelineQuerySchema = {
  type: "object",
  properties: {
    locale: { type: "string", maxLength: 20 },
    page: { type: "integer", minimum: 1, default: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100, default: 20 },
  },
  additionalProperties: false,
} as const;

export const timelineResponseSchema = {
  type: "object",
  required: ["nodes", "total", "page", "pageSize"],
  properties: {
    nodes: { type: "array", items: timelineNodeSchema },
    // The total covers BOTH sources — the declared nodes and the rows borrowed
    // through an adapter — or a client paging by it would stop early.
    total: { type: "integer" },
    page: { type: "integer" },
    pageSize: { type: "integer" },
  },
} as const;

export const timelineNodeParamsSchema = {
  type: "object",
  required: ["nodeId"],
  properties: { nodeId: { type: "string", minLength: 1, maxLength: 200 } },
  additionalProperties: false,
} as const;

export const timelineConfirmResponseSchema = {
  type: "object",
  required: ["confirmedAt", "confirmedById"],
  properties: {
    confirmedAt: { type: "string", format: "date-time" },
    confirmedById: { type: "string" },
  },
} as const;

/** What a person records on a record's timeline (F-231). */
export const recordTimelineNodeBodySchema = {
  type: "object",
  required: ["kind", "type"],
  properties: {
    kind: { type: "string", minLength: 1, maxLength: 64, examples: ["fulfilment"] },
    type: { type: "string", minLength: 1, maxLength: 64, examples: ["packed"] },
    note: {
      type: "string",
      maxLength: 1000,
      description: "For colleagues. Kept on the node, and never shown to a customer.",
    },
  },
  additionalProperties: false,
} as const;
