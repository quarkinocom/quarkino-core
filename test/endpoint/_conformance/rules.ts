/**
 * Pure logic for the cross-cutting conformance sweep (M30 T30.2).
 *
 * The sweep walks every operation in the live OpenAPI document and asserts the
 * invariants that must hold on ALL of them — auth is enforced, errors use the
 * M25 envelope, garbage never reaches a 500. Everything here is free of Fastify
 * and of the app, so the decision logic can be unit-tested against stub specs
 * instead of only being observed through a full sweep run.
 */

/** The subset of an OpenAPI operation the sweep reads. */
export interface SweptOperation {
  security?: unknown[];
  parameters?: SweptParameter[];
  requestBody?: { required?: boolean; content?: Record<string, unknown> };
  responses?: Record<string, unknown>;
}

export interface SweptParameter {
  in: string;
  name: string;
  required?: boolean;
  schema?: {
    type?: string | string[];
    enum?: unknown[];
    format?: string;
    pattern?: string;
    minLength?: number;
    maxLength?: number;
  };
}

export interface SweptSpec {
  paths: Record<string, Record<string, SweptOperation>>;
  /** Present in the real document; the hollow-response rule resolves `$ref` through it. */
  components?: { schemas?: Record<string, unknown>; responses?: Record<string, unknown> };
}

export interface OperationRef {
  /** `GET /admin/users` — the same id the endpoint inventory uses. */
  id: string;
  method: string;
  path: string;
  op: SweptOperation;
}

const HTTP_METHODS = ["get", "post", "put", "patch", "delete"] as const;

/** Every operation in the document, in a stable order. */
export function listOperations(spec: SweptSpec): OperationRef[] {
  const out: OperationRef[] = [];
  for (const [path, item] of Object.entries(spec.paths ?? {})) {
    for (const method of HTTP_METHODS) {
      const declared = item[method];
      if (!declared) continue;
      // A response may be a `$ref` to `components.responses` (the shared 429,
      // #91). The rules read what a response SAYS, so it is resolved here,
      // once, and not taught to every rule.
      const responses = Object.fromEntries(
        Object.entries(declared.responses ?? {}).map(([code, response]) => {
          const ref = (response as { $ref?: string } | undefined)?.$ref;
          const name = ref?.replace("#/components/responses/", "");
          return [code, (name && spec.components?.responses?.[name]) || response];
        }),
      );
      const op = { ...declared, responses } as SweptOperation;
      out.push({ id: `${method.toUpperCase()} ${path}`, method: method.toUpperCase(), path, op });
    }
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

/** An operation is protected when the document says it needs a credential. */
export function isProtected(op: SweptOperation): boolean {
  return Array.isArray(op.security) && op.security.length > 0;
}

/**
 * An `/admin` or `/me` operation declares a security requirement (#532).
 *
 * Extracted from the sweep so the allowlist-redundancy check can recompute it
 * unfiltered — an exemption nobody can recompute is an exemption nobody can
 * retire.
 */
export function specSecurityFindings(operations: OperationRef[]): Finding[] {
  const findings: Finding[] = [];
  for (const { id, path, op } of operations) {
    // Match on path SEGMENTS: a plain `startsWith("/me")` also swallows
    // `/media` and `/menus`, which are public by design.
    const segment = (prefix: string) => path === prefix || path.startsWith(`${prefix}/`);
    if (!(segment("/admin") || segment("/me"))) continue;
    if (isProtected(op)) continue;
    findings.push({
      id,
      rule: "spec-security",
      detail: "path implies auth but the document declares none",
    });
  }
  return findings;
}

/**
 * Webhooks authenticate with a provider signature rather than the cookie
 * scheme, so the document correctly carries no `security` for them and the
 * unauthenticated sweep would be meaningless. They are identified structurally
 * rather than listed by hand.
 */
export function isMachineAuthenticated(path: string): boolean {
  return path.startsWith("/webhooks");
}

/**
 * A value that satisfies the parameter's declared schema. The sweep wants a
 * request that gets PAST validation and reaches the auth hook — a placeholder
 * that fails schema validation would return 400 and prove nothing about the
 * guard. It must not match real data, so the string case is deliberately
 * unlikely rather than random (a random value would make failures irreproducible).
 */
export function placeholderFor(parameter: SweptParameter): string {
  const schema = parameter.schema ?? {};
  if (Array.isArray(schema.enum) && schema.enum.length > 0) return String(schema.enum[0]);
  switch (schema.type) {
    case "integer":
    case "number":
      return "1";
    case "boolean":
      return "false";
    default:
      break;
  }
  // A declared format is a validation rule, and a value that fails it would be
  // rejected at 400 before the request ever reached the guard under test.
  switch (schema.format) {
    case "date-time":
      return "2020-01-01T00:00:00.000Z";
    case "date":
      return "2020-01-01";
    case "email":
      return "conformance@example.test";
    case "uuid":
      return "00000000-0000-4000-8000-000000000000";
    case "uri":
    case "url":
      return "https://example.test/conformance";
    default:
      break;
  }
  // Same reasoning for length bounds: a currency code capped at 3 characters
  // must get 3 characters, not a long sentinel.
  const base = "zzconformancezz";
  const max = schema.maxLength;
  const min = schema.minLength ?? 0;
  let value = typeof max === "number" && max > 0 ? base.slice(0, max) : base;
  if (value.length < min) value = value.padEnd(min, "z");
  return value;
}

/** Substitute every `{param}` in the path template with a schema-valid placeholder. */
export function fillPath(path: string, parameters: SweptParameter[] = []): string {
  return path.replace(/\{([^}]+)\}/g, (_match, name: string) => {
    const parameter = parameters.find((p) => p.in === "path" && p.name === name);
    return encodeURIComponent(parameter ? placeholderFor(parameter) : "zzconformancezz");
  });
}

/**
 * Required query parameters, filled the same way. Since #78 the guards run in
 * `onRequest`, so validation can no longer pre-empt auth on the anonymous
 * sweep — but the envelope and fuzz sweeps call as a real actor, where a
 * placeholder that fails validation would still mask what they mean to prove.
 */
export function requiredQuery(parameters: SweptParameter[] = []): Record<string, string> {
  const out: Record<string, string> = {};
  for (const parameter of parameters) {
    if (parameter.in === "query" && parameter.required)
      out[parameter.name] = placeholderFor(parameter);
  }
  return out;
}

// ---------------------------------------------------------------------------
// The response contract
// ---------------------------------------------------------------------------

export interface ErrorEnvelope {
  code: string;
  message: string;
  details?: unknown;
}

/**
 * Parse a response body as the M25 error envelope, or explain why it is not
 * one. The explanation is the finding — "not an envelope" is useless in a
 * failure message, "top-level keys: message, error, statusCode" is actionable.
 */
export function readEnvelope(body: string): { envelope?: ErrorEnvelope; problem?: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { problem: `body is not JSON: ${body.slice(0, 60)}` };
  }
  if (typeof parsed !== "object" || parsed === null) return { problem: "body is not an object" };
  const record = parsed as Record<string, unknown>;
  const error = record.error;
  if (typeof error !== "object" || error === null || Array.isArray(error)) {
    return { problem: `no \`error\` object; top-level keys: ${Object.keys(record).join(", ")}` };
  }
  const inner = error as Record<string, unknown>;
  if (typeof inner.code !== "string") return { problem: "`error.code` is not a string" };
  if (typeof inner.message !== "string") return { problem: "`error.message` is not a string" };
  return { envelope: { code: inner.code, message: inner.message, details: inner.details } };
}

/** A code the client can switch on must exist in the registry — an ad-hoc string cannot. */
export function isRegisteredCode(code: string, registry: readonly string[]): boolean {
  return registry.includes(code);
}

// ---------------------------------------------------------------------------
// The allowlist ratchet
// ---------------------------------------------------------------------------

export type ConformanceRule =
  | "unauth"
  | "forbidden"
  | "envelope"
  | "fuzz"
  | "spec-security"
  | "spec-error-envelope"
  | "spec-response-schema"
  | "spec-refusal-status"
  | "spec-path-param-bound"
  | "spec-credential-property"
  | "spec-input-bounds";

export interface AllowlistEntry {
  id: string;
  rule: ConformanceRule | string;
  /**
   * `by-design` — the rule genuinely does not apply here and never will (a login
   * endpoint cannot require a session). Permanent, needs no issue.
   * `debt` — the rule SHOULD hold and does not yet. Needs a tracked issue, and
   * the entry is expected to disappear when that issue is closed.
   */
  kind: "by-design" | "debt";
  reason: string;
  issue?: string;
}

export const allowlistKey = (id: string, rule: string): string => `${rule}::${id}`;

export function isAllowlisted(entries: AllowlistEntry[], id: string, rule: string): boolean {
  return entries.some((e) => e.id === id && e.rule === rule);
}

/**
 * An allowlist entry is a promise to come back to something. Without a reason
 * and a tracked issue it is just a silenced test, so entries missing either are
 * reported and fail the suite — that is what stops the list becoming a place
 * where failures go to be forgotten.
 */
export function validateAllowlist(entries: AllowlistEntry[]): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const key = allowlistKey(entry.id, entry.rule);
    if (seen.has(key)) problems.push(`${key}: duplicate entry`);
    seen.add(key);
    if (!entry.id) problems.push(`${key}: missing id`);
    if (!entry.rule) problems.push(`${key}: missing rule`);
    if (entry.kind !== "by-design" && entry.kind !== "debt") {
      problems.push(`${key}: kind must be "by-design" or "debt"`);
    }
    if (!entry.reason || entry.reason.trim().length < 10) {
      problems.push(`${key}: reason must explain why (at least 10 characters)`);
    }
    // Debt is a promise to come back; without a tracked issue it is just a
    // silenced test. By-design entries are permanent and need no issue.
    if (entry.kind === "debt" && !/^#\d+$/.test(entry.issue ?? "")) {
      problems.push(`${key}: a "debt" entry must reference a tracker issue like "#42"`);
    }
  }
  return problems;
}

/** Entries whose rule/id no longer corresponds to a real operation — the ratchet loosened. */
export function staleAllowlistEntries(entries: AllowlistEntry[], liveIds: string[]): string[] {
  return entries.filter((e) => !liveIds.includes(e.id)).map((e) => allowlistKey(e.id, e.rule));
}

// ---------------------------------------------------------------------------
// Document-level contract rules (#532)
// ---------------------------------------------------------------------------

/**
 * These read the OpenAPI document rather than issuing requests, because the
 * defect class they hunt is a disagreement between what the document DECLARES
 * and what the handler DOES — and Fastify resolves that disagreement silently,
 * in favour of the document, on the way out.
 *
 * That is #530 in the other direction. `removeAdditional` dropped undeclared
 * fields on the way IN; the response serialiser drops undeclared fields on the
 * way OUT. A handler can return a field forever without one reaching a client.
 */

type Json = Record<string, unknown>;

function jsonSchemaOf(response: unknown): Json | undefined {
  const content = (response as Json | undefined)?.content as Json | undefined;
  const media = content?.["application/json"] as Json | undefined;
  return media?.schema as Json | undefined;
}

/** Any declared content type — a CSV export declares `text/csv`, not JSON. */
function declaresAnyContent(response: unknown): boolean {
  const content = (response as Json | undefined)?.content as Json | undefined;
  return !!content && Object.keys(content).length > 0;
}

/**
 * Every declared 4xx/5xx must use the shared `ErrorResponse` envelope.
 *
 * A locally re-declared error shape is not merely duplication. The envelope
 * carries `details` with `additionalProperties: true`; a hand-written copy that
 * omits that silently drops every `details` key except `fields` — verified with
 * fast-json-stringify, the serialiser Fastify actually uses. `AppError` accepts
 * arbitrary `details`, so the copy is a trap armed for whoever adds the first
 * non-`fields` detail.
 */
export function specErrorEnvelopeFindings(operations: OperationRef[]): Finding[] {
  const findings: Finding[] = [];
  for (const { id, op } of operations) {
    for (const [code, response] of Object.entries(op.responses ?? {})) {
      if (!/^[45]\d\d$/.test(code)) continue;
      const schema = jsonSchemaOf(response);
      const ref = typeof schema?.$ref === "string" ? schema.$ref : "";
      if (!ref.includes("ErrorResponse")) {
        findings.push({
          id,
          rule: "spec-error-envelope",
          detail: `${code} does not use the shared ErrorResponse envelope`,
        });
      }
    }
  }
  return findings;
}

/**
 * Every declared success response must say what it returns.
 *
 * `204` is exempt by definition. A response that declares a non-JSON content
 * type (a CSV export) satisfies this — what is refused is a success code with
 * no declared content at all, which documents nothing and validates nothing.
 */
export function specResponseSchemaFindings(operations: OperationRef[]): Finding[] {
  const findings: Finding[] = [];
  for (const { id, op } of operations) {
    for (const [code, response] of Object.entries(op.responses ?? {})) {
      if (!/^2\d\d$/.test(code) || code === "204") continue;
      if (declaresAnyContent(response)) continue;
      findings.push({
        id,
        rule: "spec-response-schema",
        detail: `${code} declares no response content — nothing is validated or documented`,
      });
    }
  }
  return findings;
}

/**
 * A 2xx JSON schema through which **no property can survive** (#897, #949).
 *
 * ## Documented and documented-as-nothing are opposite conditions
 *
 * `spec-response-schema` above asks one question — does this response declare
 * any content? — so `{"type":"object"}` with no `properties` PASSES, because
 * content is declared. Fastify then serialises every such body to `{}`. Only
 * one of those two states is intentional and the rule could not tell them
 * apart (#897).
 *
 * ## Three spellings, one condition
 *
 * 🔴 The third was not in #897 and is the one that looks most deliberate.
 *
 *   1. `{ type: "object" }` — an object with nothing that lets a property
 *      through. Three today, all `DELETE`s, all #895.
 *   2. `{ type: ["object", "null"] }` and friends — the same, wearing a union.
 *   3. `{ type: ["object","array","string","number","boolean","null"] }` — a
 *      union that declares EVERYTHING and serialises NOTHING (#949). It reads
 *      as the most permissive of the three and is the most destructive: the
 *      audit log's `metadata`, the support visit's evidentiary `metadata`, a
 *      coupon rulebook's `audience.query` and a timeline node's `payload` all
 *      arrived as `{}` while the column held the answer.
 *
 * The condition is the same in all three: a node that can hold an object, and
 * declares no `properties`, no `additionalProperties`, no `$ref` and no
 * composition. What is NOT flagged is `additionalProperties: true` — that lets
 * everything through, which is a different question (#922) with a different
 * answer.
 *
 * ## Why it walks, and where it stops
 *
 * #897 measured the ROOT and found three. Two of #949's are properties two
 * levels down, so a root-only rule would have called this file complete while
 * the audit log was still empty on the wire. It descends `properties`, `items`
 * and `allOf`/`anyOf`/`oneOf`, resolving `$ref` through `components.schemas`,
 * with a depth bound — a recursive schema would otherwise not terminate, and
 * the bound is stated rather than discovered.
 */
export function specHollowResponseFindings(
  operations: OperationRef[],
  spec?: SweptSpec,
): Finding[] {
  const schemas = (spec?.components?.schemas ?? {}) as Record<string, unknown>;

  const resolve = (node: unknown, depth = 0): unknown => {
    if (depth > 8 || typeof node !== "object" || node === null) return node;
    const ref = (node as Json).$ref;
    if (typeof ref !== "string" || !ref.startsWith("#/components/schemas/")) return node;
    return resolve(schemas[ref.slice("#/components/schemas/".length)], depth + 1);
  };

  const canHoldObject = (node: Json): boolean => typesOf(node).includes("object");

  const isHollow = (node: Json): boolean =>
    canHoldObject(node) &&
    ![
      "properties",
      "additionalProperties",
      "$ref",
      "allOf",
      "anyOf",
      "oneOf",
      "patternProperties",
    ].some((key) => key in node);

  const findings: Finding[] = [];
  for (const { id, op } of operations) {
    for (const [code, response] of Object.entries(op.responses ?? {})) {
      if (!/^2\d\d$/.test(code) || code === "204") continue;
      const root = jsonSchemaOf(response);
      if (!root) continue;

      const seen = new Set<unknown>();
      const walk = (raw: unknown, path: string, depth: number): void => {
        if (depth > 12) return;
        const node = resolve(raw);
        if (typeof node !== "object" || node === null) return;
        if (seen.has(node)) return;
        seen.add(node);
        const json = node as Json;
        if (isHollow(json)) {
          findings.push({
            id,
            rule: "spec-hollow-response",
            detail:
              `${code}${path} declares an object no property can survive — ` +
              "fast-json-stringify emits `{}` for it. Declare the properties, or " +
              "`additionalProperties: true` if the shape is genuinely open",
          });
        }
        const properties = json.properties;
        if (typeof properties === "object" && properties !== null) {
          for (const [key, child] of Object.entries(properties)) {
            walk(child, `${path}.${key}`, depth + 1);
          }
        }
        if (json.items) walk(json.items, `${path}[]`, depth + 1);
        for (const key of ["allOf", "anyOf", "oneOf"] as const) {
          const branch = json[key];
          if (Array.isArray(branch)) {
            branch.forEach((sub, index) => walk(sub, `${path}(${key}.${index})`, depth + 1));
          }
        }
      };
      walk(root, "", 0);
    }
  }
  return findings;
}

// --- open response nodes (#922, #1096) --------------------------------------

/** The marker `openResponse` stamps; re-declared here so the rule is pure. */
export const OPEN_RESPONSE_MARKER = "Open by design — ";

/** Keywords that constrain a node — a node with none of them passes anything. */
const CONSTRAINING_KEYWORDS = [
  "type",
  "properties",
  "additionalProperties",
  "patternProperties",
  "items",
  "$ref",
  "allOf",
  "anyOf",
  "oneOf",
  "not",
  "enum",
  "const",
] as const;

/**
 * Whether Fastify filters NOTHING at this node, and why not.
 *
 * Two shapes, and only two. An object with `additionalProperties: true` passes
 * every key a mapper puts on it. A node with no constraining keyword at all —
 * `{}`, or `openValue(reason)`'s bare description — is handed to
 * `JSON.stringify` whole, so it passes an object, and everything inside that
 * object, just the same. A map (`additionalProperties: {schema}`) is NOT open:
 * its keys are free, but each value is filtered by the schema.
 */
function openness(node: Json): "object" | "value" | null {
  if (node.additionalProperties === true) return "object";
  if (!CONSTRAINING_KEYWORDS.some((keyword) => keyword in node)) return "value";
  // A list with no `items` serialises each element with `JSON.stringify` — the
  // same pass-through, one level down, and easier to miss.
  if (typesOf(node).includes("array") && !("items" in node) && !("prefixItems" in node)) {
    return "value";
  }
  return null;
}

/**
 * Every node Fastify may not filter carries its REASON, at any depth (#922,
 * #1096).
 *
 * Fastify serialises every response through its declared schema and drops what
 * the schema does not name — which is what holds most "this field is never
 * returned" claims in this codebase. An open node switches that off for itself
 * and everything under it. #922 found 43 operations whose ROOT was open, almost
 * all by inheritance rather than by decision: an inline `{ type: "object",
 * additionalProperties: true }` copied from the route next door. It closed them
 * and scoped this rule to roots, because one level down stood a second
 * population it had measured and not triaged — 305 nodes over 150 schema paths.
 *
 * #1096 triaged it. Most of it is genuinely open and was always going to be:
 * an entry's `data` follows its content type's field set, a field's `config`
 * follows its field type, a report row follows its report — author-defined JSON
 * whose whole point is that this codebase does not know the shape. Those say
 * so, with `openResponse(reason)` or `openValue(reason)`, and the reason is in
 * the published document. The rest were open by inheritance and declare their
 * properties now; `order.shipTo`, the largest single node at 28 operations, was
 * one of them.
 *
 * So the rule is not "never open", it is "open WITH the reason, in the
 * document", and it fails in both directions: an open node with no marker, and
 * a marker on a node that is not open — a reason describing a decision no
 * longer in force.
 *
 * Walks what the serialiser walks: `properties`, `items`,
 * `additionalProperties` when it is a schema, and every `allOf`/`anyOf`/`oneOf`
 * branch, with `$ref` resolved. It does NOT descend into an open node: nothing
 * under it is filtered, so what its children declare is documentation, not a
 * boundary, and the one reason on the open node covers them.
 */
export function specOpenResponseFindings(operations: OperationRef[], spec?: SweptSpec): Finding[] {
  const findings: Finding[] = [];
  walkResponseNodes(operations, spec, ({ id, code, path, node }) => {
    const open = openness(node);
    const marked =
      typeof node.description === "string" && node.description.startsWith(OPEN_RESPONSE_MARKER);
    const where = `${code}${path || " (root)"}`;
    if (open && !marked) {
      findings.push({
        id,
        rule: "spec-open-response",
        detail:
          `${where} is ${open === "object" ? "an open object" : "an untyped value"} with no ` +
          "reason — Fastify filters nothing at or under it, so every property any mapper on " +
          "this path returns reaches the client, today and after every future refactor. " +
          "Declare the properties, or `openResponse(reason)` / `openValue(reason)` if it is " +
          "genuinely open",
      });
    }
    if (marked && !open) {
      findings.push({
        id,
        rule: "spec-open-response",
        detail:
          `${where} carries the open-by-design reason on a node that is NOT open — the ` +
          "schema filters it, so the reason describes a decision that is not in force. Drop " +
          "the marker, or reopen the node if it really is open",
      });
    }
  });
  return findings;
}

/**
 * What the open-response rule can see, for its floors: every node it visited,
 * and how many of those were open.
 *
 * Counted by the rule's OWN walk. A floor computed by a second traversal would
 * go on reporting a healthy population while the rule's walk had stopped
 * descending — the failure a floor exists to catch.
 */
export function openResponseCorpus(
  operations: OperationRef[],
  spec?: SweptSpec,
): { nodes: number; open: number; roots: number } {
  let nodes = 0;
  let open = 0;
  let roots = 0;
  walkResponseNodes(operations, spec, ({ path, node }) => {
    nodes += 1;
    if (!path) roots += 1;
    if (openness(node)) open += 1;
  });
  return { nodes, open, roots };
}

/**
 * Every schema node under a 2xx JSON response, `$ref`s resolved, stopping at
 * an open node.
 *
 * Per RESPONSE, not per sweep: a schema shared by forty operations is reported
 * against each of them, or an open node reads as one endpoint's problem.
 */
function walkResponseNodes(
  operations: OperationRef[],
  spec: SweptSpec | undefined,
  visit: (found: { id: string; code: string; path: string; node: Json }) => void,
): void {
  const schemas = (spec?.components?.schemas ?? {}) as Record<string, unknown>;
  const resolve = (node: unknown, depth = 0): unknown => {
    if (depth > 8 || typeof node !== "object" || node === null) return node;
    const ref = (node as Json).$ref;
    if (typeof ref !== "string" || !ref.startsWith("#/components/schemas/")) return node;
    return resolve(schemas[ref.slice("#/components/schemas/".length)], depth + 1);
  };

  for (const { id, op } of operations) {
    for (const [code, response] of Object.entries(op.responses ?? {})) {
      if (!/^2\d\d$/.test(code) || code === "204") continue;
      const root = jsonSchemaOf(response);
      if (!root) continue;

      const seen = new Set<unknown>();
      const walk = (raw: unknown, path: string, depth: number): void => {
        if (depth > 16) return;
        const node = resolve(raw);
        if (typeof node !== "object" || node === null) return;
        if (seen.has(node)) return;
        seen.add(node);
        const json = node as Json;
        visit({ id, code, path, node: json });
        if (openness(json)) return;

        const properties = json.properties;
        if (typeof properties === "object" && properties !== null) {
          for (const [key, child] of Object.entries(properties))
            walk(child, `${path}.${key}`, depth + 1);
        }
        if (json.items) walk(json.items, `${path}[]`, depth + 1);
        if (typeof json.additionalProperties === "object" && json.additionalProperties !== null) {
          walk(json.additionalProperties, `${path}{*}`, depth + 1);
        }
        for (const branchKey of ["allOf", "anyOf", "oneOf"] as const) {
          const branch = json[branchKey];
          if (Array.isArray(branch)) {
            branch.forEach((sub, index) => walk(sub, `${path}(${branchKey}.${index})`, depth + 1));
          }
        }
      };
      walk(root, "", 0);
    }
  }
}

// --- credential properties in a response schema (#815) ---------------------

/**
 * No 2xx schema DECLARES a credential field, at any depth (#815).
 *
 * 🔴 Found while sabotage-verifying T30.56. The plan was ordinary: make the
 * admin-user mapper return `passwordHash`, watch the PII scenario go red. The
 * test stayed GREEN — Fastify serialises through the declared response schema
 * and drops what the schema does not name, so the field never reached the wire.
 * Adding the property to the schema as well turned it red immediately.
 *
 * That is not a criticism of those scenarios: a schema is exactly where the
 * guard belongs and it works. It is a fact about what they can catch. Every
 * `expectNoPii(res.json())` in this repository is a test of the SERIALISER, so
 * the guarantee "no response at any depth carries a password hash, a two-factor
 * secret, recovery codes or a session token" rested on 749 hand-written schemas
 * each being correct, spot-checked on the handful of endpoints somebody wrote a
 * PII scenario for. Nothing looked at them as a set. This rule does.
 *
 * ## The list is the SAME list
 *
 * `credentialKeys` is passed in rather than declared here, and the sweep passes
 * `PII_KEYS` from `test/helpers/contract.ts` — the list `expectNoPii` walks a
 * response body with. One list, two enforcement points: adding a key protects
 * the wire and the document in the same commit, and the two can never drift
 * into disagreeing about what a credential is.
 *
 * ## What it does NOT cover, and where that is covered
 *
 * A schema that declares no credential property can still emit one if it is
 * open — `additionalProperties: true` switches Fastify's filtering off for that
 * node, so the mapper's whole return value goes out. That is a different rule
 * and it exists: `spec-open-response` (#922, #1096), at every depth. What it
 * leaves is by design — an open node with a stated reason, where the reason is
 * the decision and a credential is kept out on WRITE (`providerSettings` in
 * `OPEN_REASON` names the guard) rather than by the schema.
 */
export function specCredentialPropertyFindings(
  operations: OperationRef[],
  credentialKeys: readonly string[],
  spec?: SweptSpec,
): Finding[] {
  const forbidden = new Set(credentialKeys);
  const findings: Finding[] = [];
  walkSuccessSchemas(operations, spec, ({ id, code, path, key }) => {
    if (!forbidden.has(key)) return;
    findings.push({
      id,
      rule: "spec-credential-property",
      detail:
        `${code}${path}.${key} is credential material DECLARED in the response schema — ` +
        "Fastify will serialise it the moment a mapper on this path returns it, and every " +
        "`expectNoPii` on this endpoint would stay green because they assert the body the " +
        "schema produced. Remove the property",
    });
  });
  return findings;
}

/**
 * Declared 2xx properties the rule above can see — the floor for its corpus.
 *
 * 🔴 The first floor was set from the number this walk returns WITH components
 * resolved, and sabotaging the `$ref` resolution did not move it: this document
 * inlines almost everything, so the resolver contributes a handful of
 * properties out of thousands and a floor under the total cannot see it stop
 * working. {@link refResolvedProperties} is the second number, and it is the
 * one the sabotage moves.
 */
export function credentialPropertyCorpus(operations: OperationRef[], spec?: SweptSpec): number {
  let n = 0;
  walkSuccessSchemas(operations, spec, () => {
    n += 1;
  });
  return n;
}

/**
 * How many declared properties are reachable ONLY through a `$ref`.
 *
 * The difference between the walk with `components` and the walk without it.
 * A resolver that stops matching drops this to zero while the total barely
 * moves, which is precisely the blind spot a floor under the total cannot
 * report.
 */
export function refResolvedProperties(operations: OperationRef[], spec: SweptSpec): number {
  return credentialPropertyCorpus(operations, spec) - credentialPropertyCorpus(operations);
}

/**
 * Every property declared under a 2xx JSON schema, `$ref`s resolved.
 *
 * Shared by the rule and its corpus floor deliberately: a floor computed by a
 * second walk would go on reporting a healthy population while the rule's own
 * walk had stopped matching, which is the exact failure the floor exists to
 * catch. One traversal, two readers.
 */
function walkSuccessSchemas(
  operations: OperationRef[],
  spec: SweptSpec | undefined,
  visit: (found: { id: string; code: string; path: string; key: string }) => void,
): void {
  const schemas = (spec?.components?.schemas ?? {}) as Record<string, unknown>;
  const resolve = (node: unknown, depth = 0): unknown => {
    if (depth > 8 || typeof node !== "object" || node === null) return node;
    const ref = (node as Json).$ref;
    if (typeof ref !== "string" || !ref.startsWith("#/components/schemas/")) return node;
    return resolve(schemas[ref.slice("#/components/schemas/".length)], depth + 1);
  };

  for (const { id, op } of operations) {
    for (const [code, response] of Object.entries(op.responses ?? {})) {
      if (!/^2\d\d$/.test(code) || code === "204") continue;
      const root = jsonSchemaOf(response);
      if (!root) continue;

      // Per RESPONSE, not per sweep: a `$ref`d schema shared by forty
      // operations must be reported against each of them, or a leak is named
      // once and looks like one endpoint's problem.
      const seen = new Set<unknown>();
      const walk = (raw: unknown, path: string, depth: number): void => {
        if (depth > 12) return;
        const node = resolve(raw);
        if (typeof node !== "object" || node === null) return;
        if (seen.has(node)) return;
        seen.add(node);
        const json = node as Json;
        const properties = json.properties;
        if (typeof properties === "object" && properties !== null) {
          for (const [key, child] of Object.entries(properties)) {
            visit({ id, code, path, key });
            walk(child, `${path}.${key}`, depth + 1);
          }
        }
        if (json.items) walk(json.items, `${path}[]`, depth + 1);
        for (const branchKey of ["allOf", "anyOf", "oneOf"] as const) {
          const branch = json[branchKey];
          if (Array.isArray(branch)) {
            branch.forEach((sub, index) => walk(sub, `${path}(${branchKey}.${index})`, depth + 1));
          }
        }
      };
      walk(root, "", 0);
    }
  }
}

// --- input bounds ----------------------------------------------------------

const BOUNDED_FORMATS = new Set([
  "date",
  "date-time",
  "time",
  "uuid",
  "email",
  "uri",
  "url",
  "ipv4",
  "ipv6",
  "binary",
]);

function* walkSchema(schema: unknown, path = ""): Generator<[string, Json]> {
  if (typeof schema !== "object" || schema === null) return;
  const node = schema as Json;
  if (path) yield [path, node];
  const properties = node.properties;
  if (typeof properties === "object" && properties !== null) {
    for (const [key, value] of Object.entries(properties)) {
      yield* walkSchema(value, path ? `${path}.${key}` : key);
    }
  }
  if (node.items) yield* walkSchema(node.items, `${path}[]`);
  for (const key of ["allOf", "anyOf", "oneOf"] as const) {
    const branch = node[key];
    if (Array.isArray(branch)) {
      for (const [index, sub] of branch.entries()) {
        yield* walkSchema(sub, `${path}(${key}.${index})`);
      }
    }
  }
}

function typesOf(node: Json): string[] {
  const type = node.type;
  if (typeof type === "string") return [type];
  if (Array.isArray(type)) return type.filter((x): x is string => typeof x === "string");
  return [];
}

/**
 * A request that can be REFUSED by validation says so (#876).
 *
 * 425 of 677 operations declaring an input did not document `400`, and the
 * figure had not moved while the surface grew — so it was the default rather
 * than a backlog. A client generated from this document has no branch for the
 * most common failure it will meet, and the panel renders inline field errors
 * from a `details.fields` contract the spec never mentioned.
 *
 * 🔴 **The predicate is "can this request be refused", not "does it take an
 * input" — and the difference is 169 operations.** Declaring a status an
 * endpoint cannot produce is the same defect one direction over: a document
 * that promises a 400 nobody can trigger is as wrong as one that hides a 400
 * everybody will. Three ways a request can be refused:
 *
 * - **a body** — every request schema declares `additionalProperties: false`
 *   (#530, itself guarded), so an unknown key is a 400; a required body absent
 *   is one too;
 * - **a querystring** — the same strictness, so an unknown parameter is a 400;
 * - **a required header** — the order desk's `If-Match`, absent, is a 400 before
 *   the handler runs;
 * - **a path parameter carrying a BOUND** — `pattern`, `format`, `enum`,
 *   `maxLength`, or a non-string type. A bare `{ type: "string" }` path segment
 *   cannot fail validation: every string satisfies it, and an empty segment
 *   matches a different route or none. Those operations answer 404 for a bad
 *   id, which is the right answer and not this rule's business.
 *
 * `minLength: 1` deliberately does not count, for the same reason: the value
 * that would violate it is the empty path segment, and the router never gets
 * there.
 */
const REFUSABLE_TYPES = new Set(["integer", "number", "boolean"]);

function parameterCarriesABound(parameter: SweptParameter): boolean {
  const schema = parameter.schema ?? {};
  if (schema.pattern || schema.format || schema.enum || schema.maxLength !== undefined) return true;
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  return types.some((t) => typeof t === "string" && REFUSABLE_TYPES.has(t));
}

/** Whether validation can refuse this operation's request before the handler runs. */
export function requestCanBeRefused(op: SweptOperation): boolean {
  if (op.requestBody) return true;
  const parameters = op.parameters ?? [];
  if (parameters.some((p) => p.in === "query")) return true;
  // A REQUIRED header is refusable by its absence — the order desk's `If-Match`
  // is the live case, and leaving headers out of this predicate is what the
  // desk's own derivation caught (#994, #876).
  if (parameters.some((p) => p.in === "header" && (p.required || parameterCarriesABound(p)))) {
    return true;
  }
  return parameters.some((p) => p.in === "path" && parameterCarriesABound(p));
}

export function specRefusalStatusFindings(operations: OperationRef[]): Finding[] {
  const findings: Finding[] = [];
  for (const { id, op } of operations) {
    if (!requestCanBeRefused(op)) continue;
    if ("400" in (op.responses ?? {})) continue;
    findings.push({
      id,
      rule: "spec-refusal-status",
      detail: "the request can be refused by validation, but 400 is not declared",
    });
  }
  return findings;
}

/**
 * A path parameter may not declare a bound the ROUTER will not let it reach (#876).
 *
 * Fastify's `maxParamLength` is checked during routing, before validation, so
 * it is a ceiling over every declared `maxLength`. Twenty-six parameters
 * declared one above the default of 100 — two at 512, twenty at 200, four at
 * 128 — which meant the document promised a limit the caller could never test:
 * at 101 characters the answer was a 414 carrying Fastify's own body, on a
 * route whose schema said 200 was fine.
 *
 * The ceiling is now `MAX_PATH_PARAM_LENGTH`, set once and consumed by both
 * `Fastify({ maxParamLength })` and this rule, so the declaration and the
 * router cannot drift apart without something failing.
 */
export function specPathParameterBoundFindings(
  operations: OperationRef[],
  ceiling: number,
): Finding[] {
  const findings: Finding[] = [];
  for (const { id, op } of operations) {
    for (const parameter of op.parameters ?? []) {
      if (parameter.in !== "path") continue;
      const declared = parameter.schema?.maxLength;
      if (declared === undefined || declared <= ceiling) continue;
      findings.push({
        id,
        rule: "spec-path-param-bound",
        detail: `path.${parameter.name}: maxLength ${declared} is above the router's ${ceiling}`,
      });
    }
  }
  return findings;
}

/**
 * Unbounded request inputs: a string with no `maxLength`, an array with no
 * `maxItems`, a number with no `maximum`.
 *
 * None of these is a live defect today — they are the difference between a
 * bound the schema states and a bound that happens to exist further down (a
 * column width, the body-size limit). But an unbounded input is written to the
 * database as it arrives, and the schema is the only place a caller can learn
 * the limit. There are hundreds, so this is enforced as a RATCHET rather than
 * an allowlist: see `assertNoNewUnboundedInputs`.
 */
export function specInputBoundsFindings(operations: OperationRef[]): Finding[] {
  const findings: Finding[] = [];
  for (const { id, op } of operations) {
    const body = (op.requestBody?.content as Json | undefined)?.["application/json"] as
      Json | undefined;
    if (!body?.schema) continue;
    for (const [where, node] of walkSchema(body.schema)) {
      const types = typesOf(node);
      const format = typeof node.format === "string" ? node.format : "";
      if (
        types.includes("string") &&
        node.maxLength === undefined &&
        node.enum === undefined &&
        node.const === undefined &&
        !BOUNDED_FORMATS.has(format)
      ) {
        findings.push({
          id,
          rule: "spec-input-bounds",
          detail: `body.${where}: string, no maxLength`,
        });
      }
      if (types.includes("array") && node.maxItems === undefined) {
        findings.push({
          id,
          rule: "spec-input-bounds",
          detail: `body.${where}: array, no maxItems`,
        });
      }
      if (
        (types.includes("integer") || types.includes("number")) &&
        node.maximum === undefined &&
        node.enum === undefined
      ) {
        findings.push({
          id,
          rule: "spec-input-bounds",
          detail: `body.${where}: numeric, no maximum`,
        });
      }
    }
  }
  return findings;
}

// ---------------------------------------------------------------------------
// Reporting
// ---------------------------------------------------------------------------

/**
 * Every `$ref` in the document names something IN the document (#1109).
 *
 * The published contract is the one artefact a consumer outside this repository
 * reads, and every client generator resolves references eagerly: one that names
 * nothing is a hard error for the whole document, not a warning about one
 * operation. It is also where every walk in this file stops — the resolvers
 * above answer `undefined` for an absent component and end the traversal with
 * no finding, so a dangling reference is a blind spot none of them report.
 *
 * Walks the WHOLE document — every operation and every component, since a
 * component can dangle too — and resolves each reference as a JSON pointer
 * against the document itself. A reference that does not start with `#/` names
 * something outside the document, which a self-contained contract never does.
 *
 * Deliberately not allowlistable: there is no reason a published reference may
 * point at nothing.
 */
export function specDanglingReferenceFindings(spec: SweptSpec): Finding[] {
  const findings: Finding[] = [];
  const reported = new Set<string>();
  walkReferences(spec, ({ where, ref }) => {
    if (resolvesInDocument(spec, ref) || reported.has(`${where}\u0000${ref}`)) return;
    reported.add(`${where}\u0000${ref}`);
    findings.push({
      id: where,
      rule: "spec-dangling-ref",
      detail:
        `\`${ref}\` names nothing in this document. A client generator stops at it, and so ` +
        "does every schema walk in this sweep. Contribute the schema to its unit's " +
        "`sharedSchemas` (`src/models/shared.schemas.ts`) and name it by `$ref`, rather " +
        "than embedding a schema that carries an `$id`",
    });
  });
  return findings;
}

/** How many references the rule above resolved — the floor for its corpus. */
export function referenceCorpus(spec: SweptSpec): number {
  let n = 0;
  walkReferences(spec, () => {
    n += 1;
  });
  return n;
}

function walkReferences(
  spec: SweptSpec,
  visit: (found: { where: string; ref: string }) => void,
): void {
  const walk = (node: unknown, where: string): void => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item, where);
      return;
    }
    if (typeof node !== "object" || node === null) return;
    const ref = (node as Json).$ref;
    if (typeof ref === "string") visit({ where, ref });
    for (const value of Object.values(node)) walk(value, where);
  };
  for (const { id, op } of listOperations(spec)) walk(op, id);
  for (const [name, schema] of Object.entries(spec.components?.schemas ?? {})) {
    walk(schema, `components.schemas.${name}`);
  }
}

/**
 * Whether a body schema refuses `{}` (#1058): `minProperties` of at least one,
 * a non-empty `required`, an `allOf` with any member that refuses it, or an
 * `anyOf`/`oneOf` every branch of which does. Resolves `$ref` against the
 * document, so a body published as a component is judged by what it names.
 */
export function refusesEmptyObject(schema: unknown, spec?: SweptSpec, depth = 0): boolean {
  if (depth > 8 || typeof schema !== "object" || schema === null) return false;
  const node = schema as Json;
  if (typeof node.$ref === "string" && node.$ref.startsWith("#/components/schemas/")) {
    const name = node.$ref.slice("#/components/schemas/".length);
    return refusesEmptyObject(spec?.components?.schemas?.[name], spec, depth + 1);
  }
  if (typeof node.minProperties === "number" && node.minProperties >= 1) return true;
  if (Array.isArray(node.required) && node.required.length > 0) return true;
  if (
    Array.isArray(node.allOf) &&
    node.allOf.some((member) => refusesEmptyObject(member, spec, depth + 1))
  ) {
    return true;
  }
  return (["anyOf", "oneOf"] as const).some((key) => {
    const branches = node[key];
    return (
      Array.isArray(branches) &&
      branches.length > 0 &&
      branches.every((branch) => refusesEmptyObject(branch, spec, depth + 1))
    );
  });
}

/** The PATCH operations that declare a JSON body — the population the rule below judges. */
export function patchBodies(operations: OperationRef[]): { id: string; schema: unknown }[] {
  return operations.flatMap(({ id, method, op }) => {
    if (method !== "PATCH") return [];
    const body = (op.requestBody?.content as Json | undefined)?.["application/json"] as
      Json | undefined;
    return body?.schema ? [{ id, schema: body.schema }] : [];
  });
}

/**
 * A PATCH body names at least one field (#1058).
 *
 * `{}` asks for nothing. Accepted, it is answered as though something happened:
 * the handler runs its write with no column in it, Prisma still moves
 * `updatedAt`, and the timestamp an operator reads to know whether a record was
 * revised since they last looked now says it was. A client retry, a form that
 * submits an unchanged edit, or a bulk tool patching a selection each does it
 * to rows nobody touched.
 *
 * #1058 reported this as one route against twelve that refuse it. Measured, it
 * was the other way round — forty-three accepted `{}` and twelve did not — so
 * the convention is enforced here rather than remembered. Deliberately not
 * allowlistable: a PATCH that means "touch" is a different verb and should be
 * one.
 */
export function specEmptyPatchFindings(operations: OperationRef[], spec?: SweptSpec): Finding[] {
  return patchBodies(operations)
    .filter(({ schema }) => !refusesEmptyObject(schema, spec))
    .map(({ id }) => ({
      id,
      rule: "spec-empty-patch",
      detail: "the body accepts `{}` — declare `minProperties: 1`, or a field it requires",
    }));
}

/** A `#/…` JSON pointer (RFC 6901) that reaches a value in `spec`. */
function resolvesInDocument(spec: SweptSpec, ref: string): boolean {
  if (!ref.startsWith("#/")) return false;
  let node: unknown = spec;
  for (const raw of ref.slice(2).split("/")) {
    const token = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (typeof node !== "object" || node === null || !Object.hasOwn(node, token)) return false;
    node = (node as Json)[token];
  }
  return node !== undefined;
}

export interface Finding {
  id: string;
  rule: string;
  detail: string;
}

/** A compact, greppable failure report — one line per finding, sorted. */
export function formatFindings(findings: Finding[]): string {
  return findings
    .map((f) => `  [${f.rule}] ${f.id} — ${f.detail}`)
    .sort()
    .join("\n");
}
