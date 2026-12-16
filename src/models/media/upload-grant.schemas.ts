/**
 * JSON schemas for direct uploads — the grant and the confirm (M60 T60.3, T60.4).
 *
 * ## What the request may say, and what it may not
 *
 * A caller declares WHICH POLICY it is filling and WHAT IT CLAIMS about the
 * file. It does not declare a key, a size limit, a type allow-list or an
 * expiry: every one of those is read from the policy row server-side, and there
 * is deliberately no property here through which one could arrive
 * (`request-schema-strictness.test.ts` keeps `additionalProperties: false` on
 * every request body, which is what makes that a rule rather than an omission).
 *
 * `declaredSizeBytes` looks like an exception and is not. It is not a limit —
 * it is a claim, checked against the policy BEFORE a grant is minted so a
 * request storage would certainly refuse costs one round trip instead of two,
 * and checked again at confirm against the size storage actually holds
 * (T60.4 AC 7). A larger number here buys nothing.
 */

export const createUploadGrantBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["policyKey", "originalName", "contentType", "sizeBytes"],
  properties: {
    policyKey: {
      type: "string",
      minLength: 1,
      maxLength: 64,
      description:
        "The upload policy this file is being offered to. The policy decides the types, the " +
        "sizes and the renditions — the request never does.",
      examples: ["default", "form_file"],
    },
    originalName: {
      type: "string",
      minLength: 1,
      maxLength: 255,
      description: "The filename, for the policy's extension allow-list and for display.",
    },
    contentType: {
      type: "string",
      minLength: 1,
      maxLength: 255,
      description:
        "What the caller claims the file is. Never trusted: the bytes are sniffed at confirm " +
        "and a disagreement is refused there.",
      examples: ["image/png"],
    },
    sizeBytes: {
      // The same absolute ceiling `upload-policy.schemas.ts` puts on a policy's
      // own `maxBytes` (10 GiB), and for the reason the conformance ratchet
      // exists: an unbounded integer is an input a caller chooses the size of.
      // It is NOT the limit — the policy is, and it refuses far smaller numbers
      // a few lines later. This is the bound that says a claim larger than any
      // policy could ever permit is not worth parsing.
      type: "integer",
      minimum: 1,
      maximum: 10_737_418_240,
      description:
        "What the caller claims the file weighs. Checked against the policy before a grant is " +
        "minted, and against the object's real length at confirm.",
    },
  },
} as const;

/**
 * The grant, as the client receives it.
 *
 * `fields` is `additionalProperties: { type: "string" }` on purpose: the exact
 * set differs per storage driver — S3's signing fields are not the local
 * driver's — and pinning today's S3 field names into the contract would make
 * the response schema silently strip the local driver's. `fast-json-stringify`
 * removes anything the schema does not model, so a narrower shape here would
 * not be a stricter contract; it would be an upload that cannot be signed.
 */
export const uploadGrantResponseSchema = {
  type: "object",
  required: ["grant"],
  properties: {
    grant: {
      type: "object",
      required: ["id", "url", "fields", "expiresAt"],
      properties: {
        id: {
          type: "string",
          description: "Name this on the confirm call. Not the object key — the key is never sent.",
        },
        url: { type: "string", description: "POST the multipart body here." },
        fields: {
          type: "object",
          additionalProperties: { type: "string" },
          description:
            "Send these form fields, in this order, BEFORE the `file` part. Storage ignores " +
            "anything after the file, so a client that appends them signs nothing.",
        },
        expiresAt: {
          type: "string",
          format: "date-time",
          description: "After this, storage refuses the post and the grant is swept.",
        },
      },
    },
  },
} as const;

export const uploadGrantIdParamsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id"],
  properties: { id: { type: "string", minLength: 1 } },
} as const;
