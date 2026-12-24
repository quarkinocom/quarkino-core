import { OPEN_REASON, openResponse } from "../common.schemas.js";

/**
 * OpenAPI/JSON-Schema for the admin dashboard (M19). The endpoints are admin
 * cookie-secured and `private`; every response is per-admin. Widget `data` is a
 * typed-but-polymorphic payload (its shape follows the widget's `kind`), so it
 * is described loosely (`additionalProperties`) and the concrete shape lives in
 * the widget contract, not the wire schema.
 */

const widgetSizeSchema = { type: "string", enum: ["S", "M", "L", "XL"] } as const;

/** The widget's own settings schema — a small JSON Schema subset (#1096). */
const configSchemaSchema = openResponse(OPEN_REASON.jsonSchema);

/** A widget's settings, which its own `configSchema` describes (#1096). */
const WIDGET_CONFIG = "a widget's config follows that widget's own configSchema";
const widgetConfigSchema = openResponse(WIDGET_CONFIG);

/** Catalog / "add widget" picker entry — metadata only, never a resolver. */
export const widgetCatalogItemSchema = {
  type: "object",
  required: [
    "key",
    "title",
    "titleKey",
    "icon",
    "category",
    "kind",
    "sizes",
    "defaultSize",
    "configurable",
  ],
  properties: {
    key: { type: "string" },
    title: {
      type: "string",
      description: "In the request's language where `titleKey` has a message.",
    },
    titleKey: {
      type: ["string", "null"],
      description: "The message `title` came from; null when it is a literal (#20 D14).",
    },
    description: { type: "string" },
    descriptionKey: {
      type: ["string", "null"],
      description: "The message `description` came from; null when it is a literal.",
    },
    icon: { type: "string" },
    category: { type: "string" },
    capability: { type: ["string", "null"] },
    kind: { type: "string" },
    sizes: { type: "array", items: widgetSizeSchema },
    defaultSize: widgetSizeSchema,
    configurable: { type: "boolean" },
    configSchema: configSchemaSchema,
    defaultConfig: widgetConfigSchema,
    cacheTtlSeconds: { type: "integer" },
  },
} as const;

export const widgetCatalogResponseSchema = {
  type: "object",
  required: ["widgets", "categories"],
  properties: {
    widgets: { type: "array", items: widgetCatalogItemSchema },
    categories: {
      type: "array",
      description:
        "The headings the widgets above stand under, in the picker's order, each in the " +
        "request's language (#20 D14).",
      items: {
        type: "object",
        required: ["key", "label", "labelKey"],
        properties: {
          key: { type: "string", description: "What a widget's `category` names." },
          label: { type: "string" },
          labelKey: {
            type: ["string", "null"],
            description: "The message `label` came from; null when it is a literal.",
          },
        },
      },
    },
  },
} as const;

/** A composed, data-bearing widget on the dashboard. */
export const composedWidgetSchema = {
  type: "object",
  required: [
    "key",
    "title",
    "titleKey",
    "size",
    "category",
    "kind",
    "icon",
    "config",
    "error",
    "cachedAt",
    "stale",
  ],
  properties: {
    key: { type: "string" },
    title: {
      type: "string",
      description: "The tile's own title, else the widget's in the request's language.",
    },
    titleKey: {
      type: ["string", "null"],
      description:
        "The message `title` came from; null when it is the tile's own title or a literal " +
        "(#20 D14).",
    },
    color: { type: ["string", "null"] },
    size: widgetSizeSchema,
    category: { type: "string" },
    kind: { type: "string" },
    icon: { type: "string" },
    config: widgetConfigSchema,
    data: openResponse("a widget's payload is shaped by its kind (stat, list, timeseries …)", {
      nullable: true,
    }),
    error: { type: "boolean", description: "True when the resolver failed — the tile degrades." },
    cachedAt: { type: "string", format: "date-time" },
    stale: {
      type: "boolean",
      description: "True when served from cache (not re-queried this request).",
    },
  },
} as const;

export const dashboardResponseSchema = {
  type: "object",
  required: ["range", "refresh", "widgets", "unavailable"],
  properties: {
    range: { type: "integer" },
    refresh: { type: "string", enum: ["soft", "hard"] },
    widgets: { type: "array", items: composedWidgetSchema },
    unavailable: {
      type: "array",
      description:
        "Saved tiles this instance cannot show, because their widget is not installed: its " +
        "module is not enabled, or the widget was removed. They stay saved, and each returns " +
        "where it was placed when its widget does; saving a layout replaces them. A tile " +
        "whose feature is off, or that the admin may no longer see, is hidden, not listed.",
      items: {
        type: "object",
        required: ["key", "title"],
        properties: {
          key: { type: "string", description: "The saved widget key." },
          title: { type: ["string", "null"], description: "The tile's own title, if it has one." },
        },
      },
    },
  },
} as const;

export const dashboardQuerySchema = {
  type: "object",
  properties: {
    range: {
      type: "integer",
      enum: [7, 30, 90],
      default: 30,
      description:
        "Day window for time-based widgets: 7, 30 or 90 days, counted in the shop's time zone (`reports_timezone`). Any other value is refused with 400.",
    },
    refresh: {
      type: "string",
      enum: ["soft", "hard"],
      default: "soft",
      description: "soft = serve cached data; hard = bypass the cache and re-query.",
    },
  },
  additionalProperties: false,
} as const;

export const singleWidgetQuerySchema = {
  type: "object",
  properties: {
    range: { type: "integer", enum: [7, 30, 90], default: 30 },
    refresh: { type: "string", enum: ["soft", "hard"], default: "soft" },
    config: {
      type: "string",
      description: 'Optional JSON-encoded widget config (e.g. `{"role":"ADMIN"}`).',
    },
  },
  additionalProperties: false,
} as const;

/** One placement in a save request (order = array index). */
const layoutItemSchema = {
  type: "object",
  required: ["widgetKey", "size"],
  properties: {
    widgetKey: { type: "string" },
    size: widgetSizeSchema,
    title: { type: ["string", "null"], maxLength: 80 },
    color: { type: ["string", "null"] },
    config: openResponse(WIDGET_CONFIG, { nullable: true }),
  },
} as const;

export const saveLayoutBodySchema = {
  type: "object",
  required: ["widgets"],
  properties: {
    widgets: { type: "array", items: layoutItemSchema, maxItems: 40 },
  },
  additionalProperties: false,
} as const;

/** The saved layout echoed back (metadata only — no resolved data). */
export const savedLayoutResponseSchema = {
  type: "object",
  required: ["widgets"],
  properties: {
    widgets: {
      type: "array",
      items: {
        type: "object",
        required: ["key", "size", "config"],
        properties: {
          key: { type: "string" },
          size: widgetSizeSchema,
          title: { type: ["string", "null"] },
          color: { type: ["string", "null"] },
          config: widgetConfigSchema,
        },
      },
    },
  },
} as const;
