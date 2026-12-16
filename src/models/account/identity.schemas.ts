/** `/me/identities` (M81 T81.11): who a person is to other systems. */

const identitySchema = {
  type: "object",
  required: ["provider", "label", "linkedAt", "lastSeenAt"],
  properties: {
    provider: { type: "string", description: "The provider's key, as `telegram`." },
    label: {
      type: "string",
      description: "The provider's name in the request's language; its key where none is known.",
    },
    linkedAt: { type: "string", format: "date-time" },
    lastSeenAt: {
      type: ["string", "null"],
      format: "date-time",
      description: "When the provider last spoke for this person here.",
    },
  },
} as const;

export const myIdentitiesResponseSchema = {
  type: "object",
  required: ["identities"],
  properties: { identities: { type: "array", items: identitySchema } },
} as const;

export const identityProviderParamsSchema = {
  type: "object",
  required: ["provider"],
  properties: {
    provider: { type: "string", minLength: 2, maxLength: 40, pattern: "^[a-z][a-z0-9_]+$" },
  },
  additionalProperties: false,
} as const;

/** `/admin/users/{id}/identities/{provider}` (D13 of #1470). */
export const userIdentityParamsSchema = {
  type: "object",
  required: ["id", "provider"],
  properties: {
    id: { type: "string", minLength: 1, maxLength: 64 },
    provider: identityProviderParamsSchema.properties.provider,
  },
  additionalProperties: false,
} as const;
