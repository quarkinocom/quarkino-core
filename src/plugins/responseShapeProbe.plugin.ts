import fp from "fastify-plugin";
import type { FastifyInstance } from "fastify";

/**
 * The rule that would have found #1042 without an operator meeting it.
 *
 * 🔴 Four membership-plan endpoints answered `500` on every success, and two of
 * them had already written by the time they did it: the route declared the
 * bare entity where the controller sent `{ plan: … }`, so fast-json-stringify
 * raised on seven missing required properties AFTER the handler returned. The
 * operator created a plan, was told something went wrong, tried again, and was
 * told the key was taken.
 *
 * Nothing caught it, and the reason is worth more than the fix. The service
 * tests proved all eight acceptance criteria — against the SERVICES, with no
 * `app.inject` anywhere, so nothing ever serialised a response. The one suite
 * that did drive these routes asserts its passing side as **not 403**, which a
 * 500 satisfies. **A gate test whose passing side is "not 403" says nothing
 * about whether the endpoint works**, and on a route file with no other
 * endpoint-level test it is all that stands between a broken surface and a
 * green suite.
 *
 * So this checks the one thing a serialiser will silently punish: every 2xx
 * reply's payload, BEFORE serialisation, against the `required` list of the
 * response schema the route declared for that status. A route whose controller
 * sends an envelope its schema does not describe is reported by name.
 *
 * ## Where it runs, and why that is not hidden
 *
 * `preSerialization`, and only when `RESPONSE_SHAPE_PROBE=1` — which the test
 * env sets and nothing else does. The alternative was a static reader pairing
 * every route's schema with its controller's `send()`, and that is the census
 * in `response-envelope-census.test.ts`: it covers every route and can only
 * guess at what a handler returns. This one knows exactly what was sent and
 * covers only what a test exercises. The two are complements, and each one's
 * bound is the other's coverage.
 *
 * 🔴 Its blind spot, stated: **a route no test exercises is invisible here.**
 * That is why the census exists and why it runs over the whole surface.
 *
 * ## What it does NOT check
 *
 * A key the schema drops — `{ deleted: true }` against `{ type: "object" }`
 * with no `properties`, which is the two membership DELETEs (#895, W7.12).
 * Those are collected separately and reported by the census rather than failed
 * here, because "what a DELETE answers" is a decision and not a defect, and a
 * probe that fails a test for an open decision is a probe somebody switches off.
 */
export interface ResponseShapeViolation {
  /** `POST /admin/membership-plans/` — the route as Fastify knows it. */
  route: string;
  status: number;
  /** Required properties the payload did not carry. */
  missing: string[];
  /** The payload's own top-level keys, so the envelope mismatch reads at a glance. */
  sent: string[];
}

/** Keys a schema declares no property for, and would therefore drop. */
export interface ResponseShapeDrop {
  route: string;
  status: number;
  dropped: string[];
}

const violations: ResponseShapeViolation[] = [];
const drops: ResponseShapeDrop[] = [];

/** Drain the violations recorded since the last call. */
export function takeResponseShapeViolations(): ResponseShapeViolation[] {
  return violations.splice(0, violations.length);
}

/** Drain the dropped-key observations recorded since the last call. */
export function takeResponseShapeDrops(): ResponseShapeDrop[] {
  return drops.splice(0, drops.length);
}

interface ObjectSchema {
  type?: string | string[];
  required?: string[];
  properties?: Record<string, unknown>;
  additionalProperties?: unknown;
}

/** Whether `value` is a plain object a serialiser would walk property by property. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" && value !== null && !Array.isArray(value) && !Buffer.isBuffer(value)
  );
}

export default fp(function responseShapeProbePlugin(fastify: FastifyInstance) {
  // Off unless asked for. A production instance pays one string comparison at
  // boot and nothing per request.
  if (process.env.RESPONSE_SHAPE_PROBE !== "1") return;

  fastify.addHook("preSerialization", async (request, reply, payload) => {
    const status = reply.statusCode;
    if (status < 200 || status >= 300) return payload;
    if (!isPlainObject(payload)) return payload;

    const responses = request.routeOptions?.schema?.response as
      Record<string, ObjectSchema> | undefined;
    const schema = responses?.[String(status)];
    // No schema for this status means Fastify serialises whatever it is given —
    // out of scope here, and the census is what sees it.
    if (!schema || typeof schema !== "object") return payload;
    // A `$ref` carries no `required` we can read without resolving it, and 2xx
    // schemas in this codebase are inline.
    if ("$ref" in schema) return payload;

    const route = `${request.method} ${request.routeOptions?.url ?? request.url}`;
    const missing = (schema.required ?? []).filter((key) => payload[key] === undefined);
    if (missing.length > 0) {
      violations.push({ route, status, missing, sent: Object.keys(payload) });
    }

    // Observed, never failed — see the header.
    const declared = schema.properties;
    if (declared && schema.additionalProperties !== true) {
      const dropped = Object.keys(payload).filter((key) => !(key in declared));
      if (dropped.length > 0) drops.push({ route, status, dropped });
    }
    return payload;
  });
});
