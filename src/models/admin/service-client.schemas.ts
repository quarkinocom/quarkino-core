/**
 * Service clients at the desk (M81 T81.13, D81.11): `/admin/service-clients`.
 *
 * One rule shapes every schema here: a key's secret is in exactly one
 * response, the one that issued it (`issuedServiceClientKeyResponseSchema`).
 * Every other shape names a key by its prefix, which is public, and has no
 * property the hash or the secret could be put in.
 */
import { paginationMetaProperties, paginationQueryProperties } from "../common.schemas.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import { defineListContract } from "../../utils/list-query.js";
import { namedSchema } from "../named-schema.js";

/** A key that works at `now`: not revoked, not past its end. */
export const liveKeyWhere = (now: Date) => ({
  revokedAt: null,
  OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
});

/** What the list can be sorted and bounded by. */
export const serviceClientListContract = defineListContract({
  model: "ServiceClient",
  sortable: { key: "key", name: "name", createdAt: "createdAt" },
  defaultSort: "key",
  dateRanges: ["createdAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
  search: ["key", "name"],
  situations: {
    keys: {
      description: "`live`: clients with a key that works now. `none`: clients with none.",
      values: {
        live: (now) => ({ keys: { some: liveKeyWhere(now) } }),
        none: (now) => ({ keys: { none: liveKeyWhere(now) } }),
      },
    },
  },
});

export const SERVICE_CLIENT_STATUSES = ["ACTIVE", "DISABLED"] as const;
export type ServiceClientStatus = (typeof SERVICE_CLIENT_STATUSES)[number];

/** The most scopes, address ranges and live keys one client holds. */
export const SERVICE_CLIENT_MAX_SCOPES = 50;
export const SERVICE_CLIENT_MAX_RANGES = 50;
/** The highest number an operator may give a client: a thousand a second. */
export const SERVICE_CLIENT_MAX_RATE = 60_000;

/** A slug: what logs and audit entries name the client by. */
const clientKeyPattern = "^[a-z0-9][a-z0-9_-]{1,62}$";

const serviceClientKeySchema = namedSchema("ServiceClientKey", {
  type: "object",
  additionalProperties: false,
  properties: {
    id: { type: "string" },
    prefix: {
      type: "string",
      description:
        "The public part of the key: the ten characters after `qsk_`. What a log line and an " +
        "audit entry name the key by. It is not the key and proves nothing.",
    },
    label: { type: ["string", "null"] },
    state: {
      type: "string",
      enum: ["LIVE", "EXPIRED", "REVOKED"],
      description: "`LIVE` keys are the ones accepted, while their client is `ACTIVE`.",
    },
    expiresAt: { type: ["string", "null"], format: "date-time" },
    revokedAt: { type: ["string", "null"], format: "date-time" },
    lastUsedAt: {
      type: ["string", "null"],
      format: "date-time",
      description: "Written at most once a minute: it says the key is in use, not when exactly.",
    },
    createdAt: { type: "string", format: "date-time" },
  },
  required: ["id", "prefix", "label", "state", "expiresAt", "revokedAt", "lastUsedAt", "createdAt"],
} as const);

const serviceClientProperties = {
  id: { type: "string" },
  key: { type: "string", description: "The slug an operator chose. It is not a credential." },
  name: { type: "string" },
  description: { type: ["string", "null"] },
  status: { type: "string", enum: SERVICE_CLIENT_STATUSES },
  scopes: { type: "array", items: { type: "string" } },
  allowedIps: {
    type: "array",
    items: { type: "string" },
    description: "Address ranges (CIDR) the client may call from. Empty: any.",
  },
  ratePerMinute: {
    type: ["integer", "null"],
    description: "Requests a minute. Null: the `service` tier's own number.",
  },
  createdAt: { type: "string", format: "date-time" },
  updatedAt: { type: "string", format: "date-time" },
} as const;

const serviceClientRequired = [
  "id",
  "key",
  "name",
  "description",
  "status",
  "scopes",
  "allowedIps",
  "ratePerMinute",
  "createdAt",
  "updatedAt",
] as const;

/** A client as the list shows it: with how many of its keys are live, and no key. */
const serviceClientSummarySchema = {
  type: "object",
  additionalProperties: false,
  properties: { ...serviceClientProperties, liveKeys: { type: "integer" } },
  required: [...serviceClientRequired, "liveKeys"],
} as const;

/** A client with every key it has had, newest first, each by its prefix. */
const serviceClientSchema = namedSchema("ServiceClient", {
  type: "object",
  additionalProperties: false,
  properties: {
    ...serviceClientProperties,
    keys: { type: "array", items: serviceClientKeySchema },
  },
  required: [...serviceClientRequired, "keys"],
} as const);

const clientScopeSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    key: { type: "string" },
    label: { type: "string", description: "Its name, in the reader's language (#221)." },
    labelKey: {
      type: ["string", "null"],
      description: "The catalogue key of `label`; null where its unit names none.",
    },
    description: {
      type: "string",
      description: "What it lets a client do, in the reader's language.",
    },
    descriptionKey: {
      type: ["string", "null"],
      description: "The catalogue key of `description`; null where its unit names none.",
    },
  },
  required: ["key", "label", "description"],
} as const;

export const serviceClientIdParamsSchema = {
  type: "object",
  additionalProperties: false,
  properties: { id: { type: "string", minLength: 1, maxLength: 64 } },
  required: ["id"],
} as const;

export const serviceClientKeyParamsSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    id: { type: "string", minLength: 1, maxLength: 64 },
    keyId: { type: "string", minLength: 1, maxLength: 64 },
  },
  required: ["id", "keyId"],
} as const;

export const serviceClientListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { ...serviceClientListContract.queryProperties, ...paginationQueryProperties },
} as const;

export const serviceClientListResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    serviceClients: { type: "array", items: serviceClientSummarySchema },
    availableScopes: {
      type: "array",
      items: clientScopeSchema,
      description:
        "Every scope a client can be given on this instance: the ones its composed modules declare.",
    },
    ...paginationMetaProperties,
  },
  required: ["serviceClients", "availableScopes", "total", "page", "pageSize"],
} as const;

export const serviceClientResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: { serviceClient: serviceClientSchema },
  required: ["serviceClient"],
} as const;

const scopesProperty = {
  type: "array",
  maxItems: SERVICE_CLIENT_MAX_SCOPES,
  uniqueItems: true,
  items: { type: "string", minLength: 3, maxLength: 80 },
  description:
    "Scopes from `availableScopes` only. One no composed module declares is 422 " +
    "`service_client.scope_unknown`.",
} as const;

const allowedIpsProperty = {
  type: "array",
  maxItems: SERVICE_CLIENT_MAX_RANGES,
  uniqueItems: true,
  items: { type: "string", minLength: 3, maxLength: 49 },
  description:
    "Address ranges in CIDR form (`203.0.113.0/24`, `2001:db8::/32`; one address is `/32` or " +
    "`/128`). Empty: the client may call from anywhere.",
} as const;

const ratePerMinuteProperty = {
  type: ["integer", "null"],
  minimum: 1,
  maximum: SERVICE_CLIENT_MAX_RATE,
  description: "Requests a minute for this client. Null: the `service` tier's own number.",
} as const;

export const createServiceClientBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    key: {
      type: "string",
      pattern: clientKeyPattern,
      maxLength: 63,
      description: "A slug, fixed once chosen: audit entries and log lines name the client by it.",
    },
    name: { type: "string", minLength: 1, maxLength: 120, pattern: "\\S" },
    description: { type: ["string", "null"], maxLength: 500 },
    scopes: scopesProperty,
    allowedIps: allowedIpsProperty,
    ratePerMinute: ratePerMinuteProperty,
  },
  required: ["key", "name"],
} as const;

export const updateServiceClientBodySchema = {
  type: "object",
  additionalProperties: false,
  minProperties: 1,
  properties: {
    name: { type: "string", minLength: 1, maxLength: 120, pattern: "\\S" },
    description: { type: ["string", "null"], maxLength: 500 },
    scopes: scopesProperty,
    allowedIps: allowedIpsProperty,
    ratePerMinute: ratePerMinuteProperty,
    status: {
      type: "string",
      enum: SERVICE_CLIENT_STATUSES,
      description:
        "`DISABLED` refuses every key of the client from its next request, and revokes none: " +
        "`ACTIVE` brings them back.",
    },
  },
} as const;

export const issueServiceClientKeyBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    label: { type: ["string", "null"], maxLength: 120 },
    expiresAt: {
      type: ["string", "null"],
      format: "date-time",
      description: "When the key stops being accepted. Null or absent: it does not expire.",
    },
  },
} as const;

export const issuedServiceClientKeyResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    key: {
      type: "string",
      description:
        "The whole key, `qsk_<prefix>_<secret>`. **This response is the only place it ever " +
        "appears**: the instance keeps a hash of the secret and cannot show it again.",
    },
    serviceClientKey: serviceClientKeySchema,
  },
  required: ["key", "serviceClientKey"],
} as const;

export const serviceClientKeyResponseSchema = {
  type: "object",
  additionalProperties: false,
  properties: { serviceClientKey: serviceClientKeySchema },
  required: ["serviceClientKey"],
} as const;
