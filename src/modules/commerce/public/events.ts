import { defineDomainEvent } from "../../../services/events/define.js";

/**
 * The facts commerce states (M76 T76.3). Part of commerce's public entry: a
 * module imports an event from here to type its handler, and nothing else.
 */

const ID = { type: "string", minLength: 1, maxLength: 64 } as const;
const KEY = { type: "string", minLength: 1, maxLength: 100 } as const;

export interface OrderPlacedPayload {
  readonly orderId: string;
  readonly organizationId: string;
}

/**
 * An order was created, at checkout or by the order desk. Written with the
 * order and its lines. It says nothing of payment: that is a state, and a move
 * into it is `commerce.order.stateChanged`.
 */
export const ORDER_PLACED = defineDomainEvent<OrderPlacedPayload>({
  key: "commerce.order.placed",
  since: "1.0.0",
  contractTest: "test/integration/domain-event-emitters.test.ts",
  description: "An order was created, at checkout or by the order desk.",
  schema: {
    type: "object",
    required: ["orderId", "organizationId"],
    additionalProperties: false,
    properties: { orderId: ID, organizationId: ID },
  },
});

export interface OrderStateChangedPayload {
  readonly orderId: string;
  readonly organizationId: string;
  /** The workflow transition that moved it. */
  readonly transition: string;
  readonly from: string;
  readonly to: string;
}

/**
 * An order moved from one workflow state to another. Written with the move and
 * its effects, so a transition whose effect failed states nothing.
 */
export const ORDER_STATE_CHANGED = defineDomainEvent<OrderStateChangedPayload>({
  key: "commerce.order.stateChanged",
  since: "1.0.0",
  contractTest: "test/integration/domain-event-emitters.test.ts",
  description: "An order moved from one workflow state to another.",
  schema: {
    type: "object",
    required: ["orderId", "organizationId", "transition", "from", "to"],
    additionalProperties: false,
    properties: { orderId: ID, organizationId: ID, transition: KEY, from: KEY, to: KEY },
  },
});

/** An ISO 8601 instant, as `toISOString` writes it. */
const MOMENT = {
  type: "string",
  pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d+)?Z$",
  maxLength: 40,
} as const;

export interface CampaignChangedPayload {
  readonly campaignId: string;
  readonly key: string;
  /** What it applies to: everything, content types, terms, entries or price lists. */
  readonly scope: "ALL" | "CONTENT_TYPE" | "TERM" | "ENTRY" | "PRICE_LIST";
  readonly isActive: boolean;
  /** Its window, as it stands after the change; absent at an open end. `endsAt` is exclusive. */
  readonly startsAt?: string;
  readonly endsAt?: string;
  readonly change: "created" | "updated" | "deleted";
}

/**
 * An operator made, changed or deleted a campaign. Written with the change.
 *
 * Its window opening or closing is not a change of it: {@link CAMPAIGN_STARTED}
 * and {@link CAMPAIGN_ENDED} say those. Campaigns are the instance's (their
 * model is global), so no organisation is named.
 */
export const CAMPAIGN_CHANGED = defineDomainEvent<CampaignChangedPayload>({
  key: "commerce.campaign.changed",
  since: "1.0.0",
  contractTest: "test/integration/campaign-changed-event.test.ts",
  description:
    "An operator made, changed or deleted a campaign; its window is in the payload. A campaign is the instance's own, so the payload names no organizationId.",
  schema: {
    type: "object",
    required: ["campaignId", "key", "scope", "isActive", "change"],
    additionalProperties: false,
    properties: {
      campaignId: ID,
      key: KEY,
      scope: {
        type: "string",
        enum: ["ALL", "CONTENT_TYPE", "TERM", "ENTRY", "PRICE_LIST"],
        maxLength: 12,
      },
      isActive: { type: "boolean" },
      startsAt: MOMENT,
      endsAt: MOMENT,
      change: { type: "string", enum: ["created", "updated", "deleted"], maxLength: 7 },
    },
  },
});

export interface CampaignRunPayload {
  readonly campaignId: string;
  readonly key: string;
  readonly scope: CampaignChangedPayload["scope"];
  /** Its window as it stands; absent at an open end. `endsAt` is exclusive. */
  readonly startsAt?: string;
  readonly endsAt?: string;
}

const CAMPAIGN_RUN_SCHEMA = {
  type: "object",
  required: ["campaignId", "key", "scope"],
  additionalProperties: false,
  properties: {
    campaignId: ID,
    key: KEY,
    scope: {
      type: "string",
      enum: ["ALL", "CONTENT_TYPE", "TERM", "ENTRY", "PRICE_LIST"],
      maxLength: 12,
    },
    startsAt: MOMENT,
    endsAt: MOMENT,
  },
} as const;

/**
 * A campaign began to run: its window opened, or an operator's change made it
 * run. Told within a minute of the window by the worker, and in the transaction
 * of the change where a change did it; once for each time it starts (D-016).
 */
export const CAMPAIGN_STARTED = defineDomainEvent<CampaignRunPayload>({
  key: "commerce.campaign.started",
  since: "1.0.0",
  contractTest: "test/integration/campaign-edges.test.ts",
  description:
    "A campaign began to run: its window opened, or a change of it made it run. Within a minute of the moment. A campaign is the instance's own, so the payload names no organizationId.",
  schema: CAMPAIGN_RUN_SCHEMA,
});

/** A campaign that ran stopped: its window closed, or it was changed, switched off or deleted. */
export const CAMPAIGN_ENDED = defineDomainEvent<CampaignRunPayload>({
  key: "commerce.campaign.ended",
  since: "1.0.0",
  contractTest: "test/integration/campaign-edges.test.ts",
  description:
    "A campaign that ran stopped: its window closed, or it was changed, switched off or deleted. Within a minute of the moment. A campaign is the instance's own, so the payload names no organizationId.",
  schema: CAMPAIGN_RUN_SCHEMA,
});

export interface UnitAvailabilityChangedPayload {
  /** The product's page: one event for each published language of it. */
  readonly entryId: string;
  readonly organizationId: string;
  readonly typeKey: string;
  readonly slug: string;
  readonly entryLocale: string;
  /** The units whose offer changed, and what each offers now. Never a quantity. */
  readonly units: readonly {
    readonly productUnitId: string;
    readonly availability: "in_stock" | "reserved" | "sold" | "retired";
  }[];
}

/** More units than a product may have on sale: a bound for the schema, not a rule of the shop. */
const UNITS_IN_ONE_EVENT = 1000;

/**
 * What a published product's units offer is not what a visitor was last told
 * (D-016). Stated by the worker within a minute, from what a trigger on the
 * stock noted, so however the unit was written. A hold that came and went in
 * between says nothing. How much is on the shelf is never said.
 */
export const UNIT_AVAILABILITY_CHANGED = defineDomainEvent<UnitAvailabilityChangedPayload>({
  key: "commerce.unit.availabilityChanged",
  since: "1.0.0",
  contractTest: "test/integration/unit-availability-event.test.ts",
  description:
    "What a published product's units offer changed; one event for a product's page, within a minute, naming the units and what each offers now.",
  schema: {
    type: "object",
    required: ["entryId", "organizationId", "typeKey", "slug", "entryLocale", "units"],
    additionalProperties: false,
    properties: {
      entryId: ID,
      organizationId: ID,
      typeKey: { type: "string", minLength: 1, maxLength: 191 },
      slug: { type: "string", minLength: 1, maxLength: 2048 },
      entryLocale: { type: "string", minLength: 1, maxLength: 35 },
      units: {
        type: "array",
        minItems: 1,
        maxItems: UNITS_IN_ONE_EVENT,
        items: {
          type: "object",
          required: ["productUnitId", "availability"],
          additionalProperties: false,
          properties: {
            productUnitId: ID,
            availability: {
              type: "string",
              enum: ["in_stock", "reserved", "sold", "retired"],
              maxLength: 8,
            },
          },
        },
      },
    },
  },
});

export interface PriceChangedPayload {
  /** The product's entry. */
  readonly entryId: string;
  readonly organizationId: string;
  /** Its slug, the address a storefront rebuilds. */
  readonly slug: string;
  /** The currencies whose prices moved, each once. Never an amount. */
  readonly currencies: readonly string[];
}

/**
 * A product's own price was saved, changed or removed on its own: by an
 * operator, or by a price import. Written in the transaction of the write. A
 * write that names several currencies of one product, as an import does, is
 * one event: a later write of the same product folds its currencies into the
 * event while it is still waiting to be sent. The amount is never sent: a
 * receiver reads the price it shows from the catalogue.
 */
export const PRICE_CHANGED = defineDomainEvent<PriceChangedPayload>({
  key: "commerce.price.changed",
  since: "1.0.0",
  contractTest: "test/integration/price-changed-event.test.ts",
  description: "A product's price was saved or removed on its own; the currencies it moved in.",
  schema: {
    type: "object",
    required: ["entryId", "organizationId", "slug", "currencies"],
    additionalProperties: false,
    properties: {
      entryId: ID,
      organizationId: ID,
      slug: { type: "string", minLength: 1, maxLength: 2048 },
      currencies: {
        type: "array",
        minItems: 1,
        maxItems: 64,
        items: { type: "string", minLength: 1, maxLength: 8 },
      },
    },
  },
});
