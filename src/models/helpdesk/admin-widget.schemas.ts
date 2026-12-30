/**
 * An organisation's chat widgets at the desk (#183 D2, livechat-technical
 * §2.2, §3.2): `/admin/helpdesk/widgets*`.
 *
 * One rule shapes every schema here: the widget's signing secret is in exactly
 * one response, the one that rotated it (`rotatedWidgetSecretResponseSchema`).
 * Every other shape says whether there is one (`hasJwtSecret`) and when it was
 * made, and has no property the secret or its envelope could be put in.
 */
import { paginationMetaProperties, paginationQueryProperties } from "../common.schemas.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import {
  WIDGET_ORIGIN_MAX_LENGTH,
  WIDGET_ORIGINS_MAX,
} from "../../services/helpdesk/chat/widget-origins.js";
import { defineListContract } from "../../utils/list-query.js";
import { widgetConfigSchema } from "./widget-config.schemas.js";
import { namedSchema } from "../named-schema.js";

/** What the list can be sorted, bounded and searched by. */
export const widgetListContract = defineListContract({
  model: "HelpdeskWidget",
  sortable: { createdAt: "createdAt", name: "name" },
  defaultSort: "-createdAt",
  dateRanges: ["createdAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
  search: ["name", "key"],
});

/** How a visitor is known: by nothing, by the instance's own sign-in, or by the host app's token. */
export const WIDGET_IDENTITY_MODES = ["anonymous", "instance_session", "jwt"] as const;
export type WidgetIdentityMode = (typeof WIDGET_IDENTITY_MODES)[number];
/** What a message becomes with nobody online. */
export const WIDGET_OFFLINE_MODES = ["ticket", "queued_chat"] as const;
export type WidgetOfflineMode = (typeof WIDGET_OFFLINE_MODES)[number];
/** Where a widget stands: answering, switched off by its operator, or revoked for good. */
export const WIDGET_STATES = ["active", "inactive", "revoked"] as const;
/** The most teams one widget offers in its pre-chat form. */
export const WIDGET_DEPARTMENTS_MAX = 20;

const ID_PATTERN = "^[A-Za-z0-9_-]{1,64}$";

const nameSchema = { type: "string", minLength: 1, maxLength: 120 } as const;
const departmentIdsSchema = {
  type: "array",
  maxItems: WIDGET_DEPARTMENTS_MAX,
  uniqueItems: true,
  items: { type: "string", maxLength: 64, pattern: ID_PATTERN },
  description:
    "The organisation's active teams the pre-chat form offers. Empty: no choice. A team of " +
    "another organisation, or an inactive one, is 422 `helpdesk.widget_config_invalid`.",
} as const;
const allowedOriginsSchema = {
  type: "array",
  maxItems: WIDGET_ORIGINS_MAX,
  items: { type: "string", minLength: 1, maxLength: WIDGET_ORIGIN_MAX_LENGTH },
  description:
    "The sites that may embed the widget: each exactly `https://` + a host name + an optional " +
    "port, as a browser sends it in `Origin`. No wildcard, no path, no `http:`. Stored " +
    "normalised (lower case, the default port dropped, duplicates merged). Empty: no site yet. " +
    "An entry that is not such an origin is 422 `helpdesk.widget_config_invalid`, naming it.",
} as const;
const identityModeSchema = {
  type: "string",
  enum: WIDGET_IDENTITY_MODES,
  description:
    "`anonymous`: a visitor is a browser and nothing more. `instance_session`: a visitor " +
    "signed in on this instance is linked to their account. `jwt`: the host application vouches " +
    "for its user with a token signed by the widget's secret.",
} as const;
const offlineModeSchema = {
  type: "string",
  enum: WIDGET_OFFLINE_MODES,
  description: "What a message becomes with nobody online: a ticket, or a chat left in the queue.",
} as const;

const widgetSchema = namedSchema("HelpdeskWidget", {
  type: "object",
  additionalProperties: false,
  properties: {
    id: { type: "string" },
    key: {
      type: "string",
      description:
        "Public and random: what the embedding page names the widget by. It grants nothing, and " +
        "is never issued again once the widget is revoked.",
    },
    name: { type: "string" },
    state: {
      type: "string",
      enum: WIDGET_STATES,
      description:
        "`active` answers visitors; `inactive` is answered as an unknown widget until switched " +
        "back on; `revoked` is final.",
    },
    isActive: { type: "boolean" },
    departmentIds: { type: "array", items: { type: "string" } },
    config: widgetConfigSchema,
    allowedOrigins: { type: "array", items: { type: "string" } },
    identityMode: { type: "string", enum: WIDGET_IDENTITY_MODES },
    offlineMode: { type: "string", enum: WIDGET_OFFLINE_MODES },
    hasJwtSecret: {
      type: "boolean",
      description: "Whether a signing secret was made. The secret itself is never answered again.",
    },
    jwtSecretRotatedAt: { type: ["string", "null"], format: "date-time" },
    revokedAt: { type: ["string", "null"], format: "date-time" },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
  },
  required: [
    "id",
    "key",
    "name",
    "state",
    "isActive",
    "departmentIds",
    "config",
    "allowedOrigins",
    "identityMode",
    "offlineMode",
    "hasJwtSecret",
    "jwtSecretRotatedAt",
    "revokedAt",
    "createdAt",
    "updatedAt",
  ],
} as const);

export const widgetParamsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id"],
  properties: { id: { type: "string", pattern: ID_PATTERN } },
} as const;

export const widgetListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...widgetListContract.queryProperties,
    ...paginationQueryProperties,
    state: {
      type: "string",
      enum: WIDGET_STATES,
      description: "Only the widgets in this state. Absent: every one, revoked included.",
    },
  },
} as const;

export const widgetListResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    widgets: { type: "array", items: widgetSchema },
    ...paginationMetaProperties,
  },
  required: ["widgets", "total", "page", "pageSize"],
} as const;

export const widgetResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: { widget: widgetSchema },
  required: ["widget"],
} as const;

export const createWidgetBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["name"],
  properties: {
    name: nameSchema,
    isActive: { type: "boolean" },
    departmentIds: departmentIdsSchema,
    config: widgetConfigSchema,
    allowedOrigins: allowedOriginsSchema,
    identityMode: identityModeSchema,
    offlineMode: offlineModeSchema,
  },
} as const;

export const updateWidgetBodySchema = {
  type: "object",
  additionalProperties: false,
  minProperties: 1,
  properties: {
    name: nameSchema,
    isActive: {
      type: "boolean",
      description:
        "False switches the widget off (a page is answered as for an unknown one); true switches it back.",
    },
    departmentIds: departmentIdsSchema,
    config: { ...widgetConfigSchema, description: "Replaces the whole config; nothing is merged." },
    allowedOrigins: { ...allowedOriginsSchema, description: "Replaces the whole list." },
    identityMode: identityModeSchema,
    offlineMode: offlineModeSchema,
  },
} as const;

export const rotatedWidgetSecretResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    widget: widgetSchema,
    secret: {
      type: "string",
      description:
        "The new HS256 signing secret (256 bits, base64url). **This response is the only place it " +
        "appears**: it is sealed by the secret box and never answered again. The previous one " +
        "stops verifying at once.",
    },
  },
  required: ["widget", "secret"],
} as const;
