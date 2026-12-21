/**
 * What a route declares for the OpenAPI document that is not a schema Fastify
 * validates (#87). Each is an `x-` key on the route's `schema`, read and removed
 * by `src/plugins/openapi-shared.ts` when the document is built.
 */

/** A multipart body: its file part and its other parts, in the order sent. */
export interface MultipartBody {
  /** The file part's name, and what it must be. */
  file: { name: string; description: string };
  /** Text parts. They must arrive BEFORE the file for the parser to expose them. */
  fields?: Record<string, { description: string; required?: boolean }>;
  /** Any other text part, by name (a signed grant's fields). */
  anyField?: string;
}

/**
 * `"x-multipart": multipartBody({ file: { name: "file", description } })` on a
 * route that reads `request.file()`.
 *
 * Not a route `body` schema on purpose: the JSON-body validator would run on
 * the multipart request and refuse it, and the parser reads the parts itself.
 */
export const multipartBody = (body: MultipartBody): MultipartBody => body;

/** `"x-if-match": IF_MATCH_REQUIRED`: the operation needs the version read, as an `If-Match` header. */
export const IF_MATCH_REQUIRED = "required" as const;

declare module "fastify" {
  interface FastifySchema {
    "x-multipart"?: MultipartBody;
    "x-if-match"?: typeof IF_MATCH_REQUIRED;
  }
}
