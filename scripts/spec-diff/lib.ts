/**
 * Does this branch break the API contract? (#21, M49 T49.7)
 *
 * A field rename, a narrowed enum or a removed response code merges silently
 * today and is discovered by whichever consumer breaks first. This compares the
 * generated `docs/endpoints/openapi.json` at the merge base against the branch
 * and answers the question before the merge rather than after.
 *
 * ## Written here rather than vendored (D49.3)
 *
 * `oasdiff` is the better tool and is not reachable as an npm dependency;
 * adding a GitHub-release download to every pipeline is a supply-chain and
 * flakiness cost paid on every merge request. Atlassian's npm package
 * classifies more coarsely than #21's acceptance criteria enumerate, and brings
 * three transitive dependency trees.
 *
 * What makes a purpose-built comparator small and total here is that the
 * document is **ours and generated**: two shared components in 3.7 MB
 * (`ErrorResponse`, and since #1109 the recursive `fieldComputation`), no
 * vendor extensions we did not write, and no `$ref` soup to resolve. So the
 * code is borrowed at the level that matters — the **taxonomy** is oasdiff's,
 * cited per rule below, and the traversal is ours.
 *
 * 🔴 A `$ref` is resolved against the DOCUMENT, and until #1109 it was not: the
 * three comparisons below handed the resolver the OPERATION in its place, so no
 * reference ever resolved and a referenced schema read as empty. It went
 * unnoticed while the only reference was the error envelope, identical on both
 * sides. The first request property to move into a component reported every
 * field under it as removed.
 *
 * Rule identifiers are oasdiff's own, verbatim, so that a verdict here can be
 * looked up in their documentation and so that swapping the implementation for
 * the real tool later is a change of engine and not of vocabulary.
 * See https://www.oasdiff.com/docs/breaking-changes.
 *
 * ## When in doubt, do not fail
 *
 * False positives are the failure mode that gets a gate switched off, so a
 * change this comparator cannot classify is reported as **unclassified and
 * non-blocking** — printed, never fatal. That is a deliberate deviation from
 * oasdiff, which errs the other way. A gate that cries wolf is worse than no
 * gate.
 */

export type Severity = "breaking" | "info" | "unclassified";

export interface SpecChange {
  /** oasdiff's identifier for this rule, verbatim. */
  readonly rule: string;
  readonly severity: Severity;
  /** The path template, e.g. `/admin/entries/{id}`. */
  readonly path: string;
  /** `GET`, `POST`… or `—` for a change to the path itself. */
  readonly operation: string;
  /** One line, legible without opening the diff (#21 AC7). */
  readonly detail: string;
}

interface Schema {
  type?: string | string[];
  properties?: Record<string, Schema>;
  items?: Schema;
  required?: string[];
  enum?: unknown[];
  $ref?: string;
  [key: string]: unknown;
}

interface Parameter {
  $ref?: string;
  name?: string;
  in?: string;
  required?: boolean;
  schema?: Schema;
}

interface Operation {
  parameters?: Parameter[];
  requestBody?: { content?: Record<string, { schema?: Schema }> };
  responses?: Record<string, ResponseObject>;
  [key: string]: unknown;
}

/** A response, or a reference to one of `components.responses` (#91). */
interface ResponseObject {
  $ref?: string;
  content?: Record<string, { schema?: Schema }>;
}

interface Spec {
  paths?: Record<string, Record<string, Operation>>;
  components?: {
    schemas?: Record<string, Schema>;
    responses?: Record<string, ResponseObject>;
    parameters?: Record<string, Parameter>;
  };
  [key: string]: unknown;
}

const METHODS = ["get", "post", "put", "patch", "delete", "head", "options"] as const;
const JSON_MEDIA = "application/json";

/**
 * How deep to walk a schema before giving up.
 *
 * A bound rather than trust: a `$ref` cycle is impossible in a document with
 * one `$ref`, but a comparator that hangs the pipeline would be a worse
 * failure than one that misses a nested field, and the guard costs nothing.
 */
const MAX_DEPTH = 12;

/** One field of one schema, flattened to a dotted path. */
interface Surface {
  /** Every field path the schema declares — `entries[].author.name`. */
  readonly fields: Set<string>;
  /** Field paths their parent object lists in `required`. */
  readonly required: Set<string>;
  /** Field path → the enum values it accepts, where it declares any. */
  readonly enums: Map<string, string[]>;
  /**
   * Field path → its numeric bounds, for EVERY node the walk visits, bounded or
   * not, so "present on both sides" is a lookup (#1122). `""` is the root: a
   * body's own `minProperties` is where #1058's tightening lives.
   */
  readonly bounds: Map<string, Bounds>;
  /**
   * Field path → whether the node admits `null`, where the node says either way
   * (#1122). A node with no `type` is absent rather than `true`, although it
   * admits null too: an untyped node gaining a type is a change of type, which
   * no rule here classifies, and reporting it as a nullability change would be
   * the false positive that gets a gate switched off.
   */
  readonly nullable: Map<string, boolean>;
}

function emptySurface(): Surface {
  return {
    fields: new Set(),
    required: new Set(),
    enums: new Map(),
    bounds: new Map(),
    nullable: new Map(),
  };
}

/**
 * The bounding keywords, each with oasdiff's slug for it and which way it
 * bounds (#1122). A LOWER bound tightens when it rises; an UPPER bound tightens
 * when it falls; either tightens when it is set where there was none.
 */
const BOUNDS = [
  { keyword: "minimum", slug: "min", side: "lower" },
  { keyword: "maximum", slug: "max", side: "upper" },
  { keyword: "exclusiveMinimum", slug: "exclusive-min", side: "lower" },
  { keyword: "exclusiveMaximum", slug: "exclusive-max", side: "upper" },
  { keyword: "minLength", slug: "min-length", side: "lower" },
  { keyword: "maxLength", slug: "max-length", side: "upper" },
  { keyword: "minItems", slug: "min-items", side: "lower" },
  { keyword: "maxItems", slug: "max-items", side: "upper" },
  { keyword: "minProperties", slug: "min-properties", side: "lower" },
  { keyword: "maxProperties", slug: "max-properties", side: "upper" },
] as const;

type Bounds = Partial<Record<(typeof BOUNDS)[number]["keyword"], number>>;

function boundsOf(schema: Schema): Bounds {
  const out: Bounds = {};
  for (const { keyword } of BOUNDS) {
    const value = schema[keyword];
    // A boolean `exclusiveMinimum` is 3.0's spelling, a modifier on `minimum`
    // rather than a bound of its own. This document is 3.1 (#1131).
    if (typeof value === "number") out[keyword] = value;
  }
  return out;
}

/** `true`/`false` where the node states its nullability, `undefined` where it has no type at all. */
function admitsNull(schema: Schema): boolean | undefined {
  const members = [schema.anyOf, schema.oneOf].flatMap((list) =>
    Array.isArray(list) ? (list as Schema[]) : [],
  );
  if (schema.type === undefined && members.length === 0) return undefined;
  const types = (node: Schema | undefined): unknown[] =>
    Array.isArray(node?.type) ? node.type : [node?.type];
  return (
    schema.nullable === true ||
    types(schema).includes("null") ||
    members.some((member) => types(member).includes("null"))
  );
}

function resolve(schema: Schema | undefined, spec: Spec): Schema | undefined {
  if (!schema?.$ref) return schema;
  const name = schema.$ref.replace(COMPONENT_PREFIX, "");
  return spec.components?.schemas?.[name];
}

/** Flatten a schema into the set of field paths, requirements and enums it declares. */
function walk(
  schema: Schema | undefined,
  spec: Spec,
  prefix: string,
  out: Surface,
  depth = 0,
): void {
  const resolved = resolve(schema, spec);
  if (!resolved || depth > MAX_DEPTH) return;

  out.bounds.set(prefix, boundsOf(resolved));
  const nullable = admitsNull(resolved);
  if (nullable !== undefined) out.nullable.set(prefix, nullable);

  if (Array.isArray(resolved.enum) && prefix !== "") {
    out.enums.set(
      prefix,
      resolved.enum.map((value) => String(value)),
    );
  }

  if (resolved.items) {
    walk(resolved.items, spec, `${prefix}[]`, out, depth + 1);
  }

  const required = new Set(resolved.required ?? []);
  for (const [name, child] of Object.entries(resolved.properties ?? {})) {
    const field = prefix === "" ? name : `${prefix}.${name}`;
    out.fields.add(field);
    if (required.has(name)) out.required.add(field);
    walk(child, spec, field, out, depth + 1);
  }
}

function surfaceOf(schema: Schema | undefined, spec: Spec): Surface {
  const out = emptySurface();
  walk(schema, spec, "", out);
  return out;
}

const bodySchema = (op: Operation): Schema | undefined =>
  op.requestBody?.content?.[JSON_MEDIA]?.schema;

/**
 * A response may be a `$ref` to `components.responses`, and until #91 none was:
 * the shared 429 is, and an unresolved one read as a response with no schema,
 * so every 429 that moved to it looked like one that lost its `error`.
 */
const responseSchema = (op: Operation, status: string, spec: Spec): Schema | undefined => {
  let response = op.responses?.[status];
  const ref = response?.$ref;
  if (ref) response = spec.components?.responses?.[ref.replace("#/components/responses/", "")];
  return response?.content?.[JSON_MEDIA]?.schema;
};

const missing = <T>(before: Set<T>, after: Set<T>): T[] =>
  [...before].filter((value) => !after.has(value)).sort();

/**
 * Drop every field whose ancestor is in the same list.
 *
 * Renaming one container field removes it and every path beneath it, and
 * reporting all of them buries the finding: a single `entries` → `items` rename
 * on the entry list produced **45 breaking lines**, of which one was the
 * change and forty-four were its own descendants. #21 AC7 asks for a message
 * legible without opening the diff, and forty-five lines is a diff.
 *
 * Only the outermost is reported, because that is the change somebody made.
 * Nothing is lost: a consumer who cannot find `entries` will not be looking for
 * `entries[].author.id` either.
 */
function outermost(fields: readonly string[]): string[] {
  return fields.filter(
    (field) =>
      !fields.some(
        (other) =>
          other !== field && (field.startsWith(`${other}.`) || field.startsWith(`${other}[]`)),
      ),
  );
}

/** The field paths a dotted path hangs from, outermost first — `a[].b.c` → `a`, `a[].b`. */
function ancestors(field: string): string[] {
  const parts = field.split(".");
  const out: string[] = [];
  for (let index = 1; index < parts.length; index += 1) {
    out.push(
      parts
        .slice(0, index)
        .join(".")
        .replace(/(\[\])+$/, ""),
    );
  }
  return out;
}

/**
 * Is this field's requirement unreachable by any client that exists today?
 *
 * `required` is built per object, so `anomalyRule.band` is "required" because
 * it is required WITHIN `anomalyRule` — and asking only that question calls a
 * required leaf of a brand-new optional object a break (#744, eight lines of
 * it on M59's report-schedule bodies). It is not one: a client that omits the
 * parent is unaffected, and a client that sends it could not have done so
 * before, because the object did not exist.
 *
 * **Both halves of that sentence are load-bearing, and the second is the one
 * easy to drop.** "Under an optional parent" alone is not enough. If
 * `anomalyRule` already existed as an optional object and a required `band`
 * were added inside it, every caller already sending `anomalyRule` starts
 * getting a 400 — a real break, under an optional parent. What makes the
 * requirement unreachable is that the parent is **new**: optional, so it can
 * be omitted, and absent from the previous spec, so nobody is sending it yet.
 * Either condition without the other admits a genuine break.
 */
function underNewOptionalParent(field: string, before: Surface, after: Surface): boolean {
  return ancestors(field).some(
    (ancestor) => !before.fields.has(ancestor) && !after.required.has(ancestor),
  );
}

/**
 * Enum changes, and the one place the direction of the comparison flips.
 *
 * The two sides are opposites and treating "the enum changed" as one rule gets
 * both wrong:
 *
 * - **Request** enums describe what a client may SEND. Removing a value breaks
 *   a client that sends it; adding one cannot break anybody.
 * - **Response** enums describe what a client may RECEIVE. Adding a value
 *   breaks a client that switches exhaustively over it; removing one cannot.
 *
 * oasdiff classifies exactly this way — `request-property-enum-value-removed`
 * and `response-property-enum-value-added` are breaking, while
 * `request-property-enum-value-added` and `response-property-enum-value-removed`
 * are informational.
 *
 * An enum that appears or goes whole is the same rule in the limit (#1304):
 * a request node that BECOMES an enum refuses whatever it does not list
 * (oasdiff's `request-property-became-enum`, breaking), and a response node
 * that stops being one may now carry anything (breaking, as an added value
 * is). oasdiff names no rule for an enum dropped whole, so it is named here in
 * the grammar of `became-nullable` / `became-not-nullable`. A node that is
 * gone altogether is the removed-field rules' to report, not this one's.
 */
function enumChanges(
  before: Surface,
  after: Surface,
  side: "request" | "response",
  kind: "property" | "parameter",
  where: { path: string; operation: string; scope: string },
): SpecChange[] {
  const out: SpecChange[] = [];
  const listed = (values: readonly string[]) => values.map((v) => `\`${v}\``).join(", ");
  for (const [field, afterValues] of after.enums) {
    if (before.enums.has(field) || !before.bounds.has(field)) continue;
    out.push({
      rule: `${side}-${kind}-became-enum`,
      severity: side === "request" ? "breaking" : "info",
      path: where.path,
      operation: where.operation,
      detail: `${where.scope} \`${field}\` now accepts only ${listed(afterValues)}`,
    });
  }
  for (const [field, beforeValues] of before.enums) {
    const afterValues = after.enums.get(field);
    if (!afterValues) {
      if (!after.bounds.has(field)) continue;
      out.push({
        rule: `${side}-${kind}-became-not-enum`,
        severity: side === "response" ? "breaking" : "info",
        path: where.path,
        operation: where.operation,
        detail: `${where.scope} \`${field}\` is no longer limited to ${listed(beforeValues)}`,
      });
      continue;
    }
    const removed = missing(new Set(beforeValues), new Set(afterValues));
    const added = missing(new Set(afterValues), new Set(beforeValues));
    const id = `${side}-${kind}-enum-value`;
    if (removed.length > 0) {
      out.push({
        rule: `${id}-removed`,
        severity: side === "request" ? "breaking" : "info",
        path: where.path,
        operation: where.operation,
        detail: `${where.scope} \`${field}\` no longer accepts ${removed.map((v) => `\`${v}\``).join(", ")}`,
      });
    }
    if (added.length > 0) {
      out.push({
        rule: `${id}-added`,
        severity: side === "response" ? "breaking" : "info",
        path: where.path,
        operation: where.operation,
        detail: `${where.scope} \`${field}\` may now be ${added.map((v) => `\`${v}\``).join(", ")}`,
      });
    }
  }
  return out;
}

/**
 * A bound tightened or loosened, and a node that came to admit `null` or
 * stopped (#1122).
 *
 * 🔴 Both were invisible before, and #1058 is how it showed: 32 request bodies
 * gained `minProperties: 1`, so an empty PATCH that used to answer 200 answers
 * 400. That is a break by any reading, and the comparator printed all 32 as
 * "unclassified — review by hand".
 *
 * The direction flips between the sides, as it does for enums:
 *
 * - A **request** bound limits what a client may SEND, so tightening it breaks
 *   a client that sends what used to fit. A request node that stops admitting
 *   `null` does the same to a client that sends `null`.
 * - A **response** bound limits what a client may RECEIVE, so LOOSENING it
 *   breaks a client that relied on the old limit (a string sized to a column,
 *   an array assumed non-empty). A response node that starts admitting `null`
 *   breaks a client that dereferences it.
 *
 * Rule identifiers are oasdiff's: `<side>-<body|property|parameter>-<bound>-
 * <set|unset|increased|decreased>` and `<side>-<…>-became-(not-)nullable`,
 * with the same severities. oasdiff lists a few parameter combinations it does
 * not name (`request-parameter-max-length-unset`); the same grammar names them
 * here rather than leaving them unclassified.
 */
/**
 * Whether every value an enum listed satisfies `keyword: limit`, or
 * `undefined` where the values cannot be measured by it (#1304). A request
 * bound set in the change that drops an enum, or on a node an enum already
 * limited, narrows nothing when every value the enum admitted still fits: an
 * enum of three kinds replaced by a string of at most 64 characters widens
 * what a client may send, and reading `maxLength` "unset → set" alone called
 * that breaking.
 */
const NUMERIC_BOUNDS = new Set(["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum"]);

function enumFits(values: readonly string[], keyword: string, limit: number): boolean | undefined {
  const measure = (value: string): number | undefined => {
    if (keyword === "minLength" || keyword === "maxLength") return [...value].length;
    if (NUMERIC_BOUNDS.has(keyword)) {
      const number = Number(value);
      return value.trim() === "" || Number.isNaN(number) ? undefined : number;
    }
    return undefined;
  };
  const fits = (measured: number): boolean => {
    switch (keyword) {
      case "minLength":
      case "minimum":
        return measured >= limit;
      case "maxLength":
      case "maximum":
        return measured <= limit;
      case "exclusiveMinimum":
        return measured > limit;
      case "exclusiveMaximum":
        return measured < limit;
      default:
        return false;
    }
  };
  if (values.length === 0) return undefined;
  const measured = values.map(measure);
  if (measured.some((value) => value === undefined)) return undefined;
  return measured.every((value) => fits(value!));
}

function constraintChanges(
  before: Surface,
  after: Surface,
  side: "request" | "response",
  where: { path: string; operation: string; scope: string; parameter?: string },
): SpecChange[] {
  const out: SpecChange[] = [];
  const subject = (field: string): string => {
    if (where.parameter !== undefined) {
      return field === where.parameter ? "parameter" : "parameter-property";
    }
    return field === "" ? "body" : "property";
  };
  const named = (field: string): string =>
    field === "" ? "body" : `${subject(field).replace("-", " ")} \`${field}\``;
  const breaksWhen = (tightens: boolean): Severity =>
    (side === "request") === tightens ? "breaking" : "info";

  for (const [field, was] of before.bounds) {
    const now = after.bounds.get(field);
    if (!now) continue;
    for (const { keyword, slug, side: bound } of BOUNDS) {
      const b = was[keyword];
      const a = now[keyword];
      if (b === a) continue;
      const movement =
        b === undefined ? "set" : a === undefined ? "unset" : a > b ? "increased" : "decreased";
      const narrows =
        movement === "set" ||
        (bound === "lower" && movement === "increased") ||
        (bound === "upper" && movement === "decreased");
      // What the node admitted before was the enum's values, where it had one.
      const oldEnum = before.enums.get(field);
      const fitsOldEnum =
        narrows && a !== undefined && oldEnum ? enumFits(oldEnum, keyword, a) === true : false;
      const tightens = narrows && !fitsOldEnum;
      out.push({
        rule: `${side}-${subject(field)}-${slug}-${movement}`,
        severity: breaksWhen(tightens),
        path: where.path,
        operation: where.operation,
        detail:
          `${where.scope} ${named(field)} \`${keyword}\` ${b ?? "unset"} → ${a ?? "unset"}` +
          (fitsOldEnum ? ", which every value its old enum listed still fits" : ""),
      });
    }
  }

  for (const [field, was] of before.nullable) {
    const now = after.nullable.get(field);
    if (now === undefined || now === was) continue;
    out.push({
      rule: `${side}-${subject(field)}-${now ? "became-nullable" : "became-not-nullable"}`,
      // A request node that stops admitting null is a tightening; a response
      // node that starts admitting it is the response side's loosening.
      severity: breaksWhen(!now),
      path: where.path,
      operation: where.operation,
      detail: `${where.scope} ${named(field)} ${now ? "may now be null" : "may no longer be null"}`,
    });
  }
  return out;
}

/** The two whole documents, which every `$ref` is resolved against. */
interface Documents {
  readonly before: Spec;
  readonly after: Spec;
}

function compareResponses(
  before: Operation,
  after: Operation,
  path: string,
  operation: string,
  docs: Documents,
): SpecChange[] {
  const out: SpecChange[] = [];
  const beforeCodes = new Set(Object.keys(before.responses ?? {}));
  const afterCodes = new Set(Object.keys(after.responses ?? {}));

  for (const status of missing(beforeCodes, afterCodes)) {
    out.push({
      rule: "response-removed",
      severity: "breaking",
      path,
      operation,
      detail: `no longer documents a ${status} response`,
    });
  }
  for (const status of missing(afterCodes, beforeCodes)) {
    out.push({
      rule: "response-status-added",
      severity: "info",
      path,
      operation,
      detail: `documents a new ${status} response`,
    });
  }

  for (const status of [...beforeCodes].filter((code) => afterCodes.has(code)).sort()) {
    const b = surfaceOf(responseSchema(before, status, docs.before), docs.before);
    const a = surfaceOf(responseSchema(after, status, docs.after), docs.after);
    out.push(...compareSentSurface(b, a, `${status} response`, path, operation));
  }
  return out;
}

/**
 * What changed in a body this server SENDS, a response's or a webhook's
 * payload (#1246 T7): every rule faces the reader of the body. `scope` opens
 * each detail (`200 response`, `the payload`).
 */
function compareSentSurface(
  b: Surface,
  a: Surface,
  scope: string,
  path: string,
  operation: string,
): SpecChange[] {
  const out: SpecChange[] = [];
  for (const field of outermost(missing(b.fields, a.fields))) {
    // A RENAME arrives here as a removal plus an addition, and is reported as
    // the removal. Guessing that two unrelated changes are one rename would
    // be a heuristic that is wrong exactly when it matters; the removal is
    // breaking either way, so the verdict is right and only the wording is
    // less specific.
    out.push({
      rule: "response-property-removed",
      severity: "breaking",
      path,
      operation,
      detail: `${scope} no longer returns \`${field}\``,
    });
  }
  for (const field of outermost(missing(a.fields, b.fields))) {
    out.push({
      rule: "response-property-added",
      severity: "info",
      path,
      operation,
      detail: `${scope} also returns \`${field}\``,
    });
  }
  out.push(
    ...enumChanges(b, a, "response", "property", {
      path,
      operation,
      scope,
    }),
  );
  // A response field's requirement is a PROMISE to the client, so the
  // direction is the request side's reversed: withdrawing it breaks a client
  // generated to rely on the field, and making one is additive (#1122, and
  // #407's thirteen fields, which arrived here as "unclassified").
  for (const field of [...b.fields].filter((name) => a.fields.has(name)).sort()) {
    const was = b.required.has(field);
    const now = a.required.has(field);
    if (was === now) continue;
    out.push({
      rule: now ? "response-property-became-required" : "response-property-became-optional",
      severity: now ? "info" : "breaking",
      path,
      operation,
      detail: `${scope} \`${field}\` is ${now ? "now always returned" : "no longer always returned"}`,
    });
  }
  out.push(...constraintChanges(b, a, "response", { path, operation, scope }));
  return out;
}

function compareRequestBody(
  before: Operation,
  after: Operation,
  path: string,
  operation: string,
  docs: Documents,
): SpecChange[] {
  const out: SpecChange[] = [];
  const b = surfaceOf(bodySchema(before), docs.before);
  const a = surfaceOf(bodySchema(after), docs.after);

  for (const field of missing(a.fields, b.fields)) {
    if (!a.required.has(field)) {
      // 🔴 An OPTIONAL new request property is additive, and saying so is worth
      // eight lines (#841, W4.4). It used to `continue` in silence, so an
      // operation whose only change was one turned up as "unclassified — review
      // by hand" and somebody reviewed by hand what the comparator already knew.
      //
      // It matters most where the body is `additionalProperties: false`: there,
      // adding the property is what makes a request that used to be a 400 start
      // working, which is a widening and never a break. A caller sending the old
      // body is unaffected — that is the whole test for additive.
      out.push({
        rule: "request-property-added-optional",
        severity: "info",
        path,
        operation,
        detail: `accepts a new optional request property \`${field}\``,
      });
      continue;
    }
    if (underNewOptionalParent(field, b, a)) continue;
    out.push({
      rule: "request-property-added-required",
      severity: "breaking",
      path,
      operation,
      detail: `requires a new request property \`${field}\``,
    });
  }
  // No `underNewOptionalParent` here, deliberately, and #744 asked for one.
  // This rule only fires for a field the previous spec already declared, and a
  // field the previous spec declared has every one of its ancestors declared
  // too — `walk` cannot reach `x.y` without first adding `x`. So the escape
  // above can never apply, and writing it anyway would suggest a case it is
  // covering. The case that looks like #744's here is the opposite of it: an
  // OLD optional object gaining a requirement is a break, because callers are
  // already sending that object in its old shape.
  for (const field of a.required) {
    if (!b.fields.has(field) || b.required.has(field)) continue;
    out.push({
      rule: "request-property-became-required",
      severity: "breaking",
      path,
      operation,
      detail: `request property \`${field}\` is now required`,
    });
  }
  for (const field of outermost(missing(b.fields, a.fields))) {
    // Deliberately NOT breaking, and the reason is worth stating because it is
    // arguable: these schemas set `additionalProperties: false`, so a client
    // still sending a withdrawn property gets a 400 rather than having it
    // ignored — which is a break by any honest reading. It stays informational
    // because #21 AC2 does not list it, and because the failure mode that gets
    // a gate switched off is the false positive, not the false negative. If
    // this proves to be a real source of escapes, promote it — the change is
    // one word.
    //
    // Sightings, so the promotion decision is made on evidence rather than on
    // the next person's irritation:
    //   2026-09-17 · wave 6 #881 · `sortOrder` withdrawn from the two term write
    //     bodies. Printed, read, and already written up as BREAKING in
    //     `docs/api-versioning.md` before the comparator ran. The gate behaved
    //     as designed; it did not catch the break, and it did not need to.
    //   2026-09-17 · wave 6 #936 · the same withdrawal on the two menu-item
    //     write bodies, same wave, same author, same outcome. Four rows, zero
    //     escapes — which is the count that matters, and it is not yet an
    //     argument for promoting this. What WOULD be: a row that reached a merge
    //     without a section in `docs/api-versioning.md` describing it.
    out.push({
      rule: "request-property-removed",
      severity: "info",
      path,
      operation,
      detail: `request property \`${field}\` is gone (a strict schema will now reject it)`,
    });
  }
  out.push(...enumChanges(b, a, "request", "property", { path, operation, scope: "request body" }));
  out.push(...constraintChanges(b, a, "request", { path, operation, scope: "request" }));
  return out;
}

function compareParameters(
  before: Operation,
  after: Operation,
  path: string,
  operation: string,
  docs: Documents,
): SpecChange[] {
  const out: SpecChange[] = [];
  const key = (p: { name?: string; in?: string }) => `${p.in ?? "query"}:${p.name ?? "?"}`;
  // A parameter may be a `$ref` to `components.parameters` (#87): read what it
  // says, or every shared header reads as the nameless `query:?`.
  const resolved = (list: Parameter[] | undefined, spec: Spec): Parameter[] =>
    (list ?? []).map((p) =>
      p.$ref
        ? (spec.components?.parameters?.[p.$ref.replace("#/components/parameters/", "")] ?? p)
        : p,
    );
  const b = new Map(resolved(before.parameters, docs.before).map((p) => [key(p), p]));
  const a = new Map(resolved(after.parameters, docs.after).map((p) => [key(p), p]));

  for (const [name, parameter] of a) {
    const previous = b.get(name);
    if (!previous && parameter.required) {
      out.push({
        rule: "request-parameter-added-required",
        severity: "breaking",
        path,
        operation,
        detail: `requires a new parameter \`${name}\``,
      });
      continue;
    }
    if (previous && !previous.required && parameter.required) {
      out.push({
        rule: "request-parameter-became-required",
        severity: "breaking",
        path,
        operation,
        detail: `parameter \`${name}\` is now required`,
      });
    }
    if (!previous) {
      out.push({
        rule: "request-parameter-added",
        severity: "info",
        path,
        operation,
        detail: `accepts a new optional parameter \`${name}\``,
      });
      continue;
    }
    const beforeSurface = emptySurface();
    const afterSurface = emptySurface();
    walk(previous.schema, docs.before, name, beforeSurface);
    walk(parameter.schema, docs.after, name, afterSurface);
    out.push(
      ...enumChanges(beforeSurface, afterSurface, "request", "parameter", {
        path,
        operation,
        scope: "parameter",
      }),
      ...constraintChanges(beforeSurface, afterSurface, "request", {
        path,
        operation,
        scope: "request",
        parameter: name,
      }),
    );
  }
  for (const name of missing(new Set(b.keys()), new Set(a.keys()))) {
    // Informational for the reason `request-property-removed` is, and just as
    // arguable: querystrings here are closed (#530), so a client still sending
    // a withdrawn parameter gets a 400. The promotion rule is that rule's —
    // promote it when a removal reaches a merge without a section in
    // `docs/api-versioning.md`.
    //
    // Sightings:
    //   2026-09-22 · wave 9 #1127 · `page` and `pageSize` withdrawn from the
    //     subscriber export, which had carried the grid's querystring. Written
    //     up as BREAKING before the comparator ran; one row, zero escapes.
    out.push({
      rule: "request-parameter-removed",
      severity: "info",
      path,
      operation,
      detail: `no longer accepts parameter \`${name}\``,
    });
  }
  return out;
}

/**
 * Every difference between two documents, classified.
 *
 * Order is deterministic — by path, then by method — so two runs on one pair
 * produce one report and the CI log is diffable.
 */
export function compareSpecs(beforeSpec: unknown, afterSpec: unknown): SpecChange[] {
  const before = (beforeSpec ?? {}) as Spec;
  const after = (afterSpec ?? {}) as Spec;
  const out: SpecChange[] = [];

  const beforePaths = new Set(Object.keys(before.paths ?? {}));
  const afterPaths = new Set(Object.keys(after.paths ?? {}));

  for (const path of missing(beforePaths, afterPaths)) {
    const operations = METHODS.map((method) => before.paths![path]![method]).filter(Boolean);
    const promised = operations.length === 0 || operations.some((op) => !isExperimental(op));
    out.push({
      rule: "api-path-removed",
      severity: promised ? "breaking" : "info",
      path,
      operation: "—",
      detail: promised ? "the path is gone" : `the path is gone${EXPERIMENTAL_NOTE}`,
    });
  }
  for (const path of missing(afterPaths, beforePaths)) {
    out.push({
      rule: "api-path-added",
      severity: "info",
      path,
      operation: "—",
      detail: "a new path",
    });
  }

  for (const path of [...beforePaths].filter((p) => afterPaths.has(p)).sort()) {
    const beforeItem = before.paths![path]!;
    const afterItem = after.paths![path]!;
    for (const method of METHODS) {
      const b = beforeItem[method];
      const a = afterItem[method];
      const operation = method.toUpperCase();
      if (b && !a) {
        out.push({
          rule: "api-operation-removed",
          severity: isExperimental(b) ? "info" : "breaking",
          path,
          operation,
          detail: isExperimental(b)
            ? `the operation is gone${EXPERIMENTAL_NOTE}`
            : "the operation is gone",
        });
        continue;
      }
      if (!b && a) {
        out.push({
          rule: "api-operation-added",
          severity: "info",
          path,
          operation,
          detail: "a new operation",
        });
        continue;
      }
      if (!b || !a) continue;

      const changes = [
        ...compareStability(b, a, path, operation),
        ...compareOperationId(b, a, path, operation),
        ...compareResponses(b, a, path, operation, { before, after }),
        ...compareRequestBody(b, a, path, operation, { before, after }),
        ...compareParameters(b, a, path, operation, { before, after }),
      ].map((change) => (isExperimental(b) ? allowedInAMinor(change) : change));
      // Something moved and no rule recognised it. Printed, never fatal — see
      // the note at the top of this file about which failure mode actually
      // gets a gate switched off. Compared DEREFERENCED, as oasdiff compares:
      // a schema moved unchanged into a shared component is a change of
      // spelling, not of contract (#1109).
      if (changes.length === 0 && meaningOf(b, before) !== meaningOf(a, after)) {
        out.push({
          rule: "unclassified",
          severity: "unclassified",
          path,
          operation,
          detail: "changed in a way this comparator does not classify — review by hand",
        });
      }
      out.push(...changes);
    }
  }
  out.push(...compareWebhooks(before, after));
  out.push(...compareErrorKeys(before, after));
  return out;
}

/**
 * Where the document lists what a webhook receiver is sent (#1246 T7, W3):
 * OpenAPI 3.1's own `webhooks`, one entry per event, keyed by the event's key,
 * its `post` the request a receiver gets.
 */
export const WEBHOOKS_KEY = "webhooks";

/** The operation a change to a webhook is reported under. */
export const WEBHOOK_OPERATION = "WEBHOOK";

/**
 * What a receiver is sent is a contract with a stranger, read the way a
 * response is: an event gone, a property gone or no longer always sent, a new
 * value in an enum the receiver switches on, each breaks a receiver as it
 * breaks a client. A new event or a new property breaks nobody. An event
 * whose base side is experimental may change in a minor release, as an
 * experimental operation may; the mark is the event's own `stability`.
 */
function compareWebhooks(before: Spec, after: Spec): SpecChange[] {
  type Webhook = Record<string, Operation>;
  const webhooksOf = (spec: Spec): Record<string, Webhook> => {
    const webhooks = spec[WEBHOOKS_KEY];
    return webhooks !== null && typeof webhooks === "object" && !Array.isArray(webhooks)
      ? (webhooks as Record<string, Webhook>)
      : {};
  };
  const was = webhooksOf(before);
  const is = webhooksOf(after);
  const operation = WEBHOOK_OPERATION;
  const out: SpecChange[] = [];
  const keysWas = new Set(Object.keys(was));
  const keysIs = new Set(Object.keys(is));
  for (const key of missing(keysWas, keysIs)) {
    const experimental = isExperimental(was[key]!.post);
    out.push({
      rule: "webhook-removed",
      severity: experimental ? "info" : "breaking",
      path: key,
      operation,
      detail: experimental
        ? `the event is no longer sent${EXPERIMENTAL_NOTE}`
        : "the event is no longer sent",
    });
  }
  for (const key of missing(keysIs, keysWas)) {
    out.push({
      rule: "webhook-added",
      severity: "info",
      path: key,
      operation,
      detail: "a new event",
    });
  }
  for (const key of [...keysWas].filter((name) => keysIs.has(name)).sort()) {
    const b = was[key]!.post;
    const a = is[key]!.post;
    if (!b || !a) continue;
    const changes = [
      ...compareStability(b, a, key, operation),
      ...compareSentSurface(
        surfaceOf(bodySchema(b), before),
        surfaceOf(bodySchema(a), after),
        "the payload",
        key,
        operation,
      ),
    ].map((change) => (isExperimental(b) ? allowedInAMinor(change) : change));
    if (changes.length === 0 && meaningOf(b, before) !== meaningOf(a, after)) {
      out.push({
        rule: "unclassified",
        severity: "unclassified",
        path: key,
        operation,
        detail: "changed in a way this comparator does not classify — review by hand",
      });
    }
    out.push(...changes);
  }
  return out;
}

/**
 * Where the document lists every key an error can carry in `error.key`
 * (M80 T80.6, `docs/api-versioning.md`).
 */
export const ERROR_KEYS_KEY = "x-error-keys";

/**
 * A key is contract from the release that first lists it: a client switches on
 * it, so one that is gone, or renamed (which is one gone and one new), breaks
 * that client exactly as a removed enum value does. A new key breaks nobody:
 * `error.code` still says what kind of refusal it is.
 *
 * A base that lists none promised none, so the list appearing is a note and
 * nothing more; that is the release this shipped in, compared with the one
 * before it.
 */
function compareErrorKeys(before: Spec, after: Spec): SpecChange[] {
  const listOf = (spec: Spec): Set<string> | undefined => {
    const keys = spec[ERROR_KEYS_KEY];
    return Array.isArray(keys)
      ? new Set(keys.filter((key): key is string => typeof key === "string"))
      : undefined;
  };
  const was = listOf(before);
  const is = listOf(after);
  const at = { path: "error.key", operation: "—" } as const;
  if (!was) {
    return is
      ? [
          {
            rule: "error-keys-listed",
            severity: "info",
            ...at,
            detail: `the document now lists its error keys (${is.size})`,
          },
        ]
      : [];
  }
  if (!is) {
    return [
      {
        rule: "error-keys-unlisted",
        severity: "breaking",
        ...at,
        detail: `the document no longer lists its error keys (${was.size} were promised)`,
      },
    ];
  }
  return [
    ...missing(was, is).map((key): SpecChange => ({
      rule: "error-key-removed",
      severity: "breaking",
      ...at,
      detail: `\`${key}\` is gone: a client that switches on it no longer matches`,
    })),
    ...missing(is, was).map((key): SpecChange => ({
      rule: "error-key-added",
      severity: "info",
      ...at,
      detail: `\`${key}\` is new`,
    })),
  ];
}

/**
 * The mark an operation carries while its contract is not promised yet
 * (M75 T75.1, `docs/api-versioning.md`). Absent means stable.
 */
export const STABILITY_KEY = "x-stability";
const EXPERIMENTAL_NOTE = " (experimental: allowed in a minor release)";

function isExperimental(operation: Operation | undefined): boolean {
  return operation?.[STABILITY_KEY] === "experimental";
}

/**
 * A break of an operation that was experimental on the BASE side is reported
 * and does not fail: the promise it would break was never made. What the
 * operation says about itself after the change does not count, or marking an
 * operation experimental in the same change would excuse breaking it.
 */
function allowedInAMinor(change: SpecChange): SpecChange {
  if (change.severity !== "breaking") return change;
  return { ...change, severity: "info", detail: `${change.detail}${EXPERIMENTAL_NOTE}` };
}

/**
 * The mark itself. Taking a stable operation back to experimental withdraws a
 * promise, which is a break like any other; the other direction makes one.
 */
function compareStability(
  b: Operation,
  a: Operation,
  path: string,
  operation: string,
): SpecChange[] {
  if (isExperimental(b) === isExperimental(a)) return [];
  return [
    isExperimental(a)
      ? {
          rule: "api-stability-decreased",
          severity: "breaking",
          path,
          operation,
          detail: "a stable operation is now marked experimental — its promise is withdrawn",
        }
      : {
          rule: "api-stability-increased",
          severity: "info",
          path,
          operation,
          detail: "an experimental operation is now stable",
        },
  ];
}

/**
 * An operation's `operationId`: the name its function has in a generated client
 * (#1132).
 *
 * oasdiff reports `api-operation-id-removed` at INFO by default. The HTTP
 * exchange is unchanged, so a hand-written client is unaffected. It documents
 * raising the level for a team whose clients are generated, and this is one:
 * the panel's data layer is generated from this document (#13). A renamed id
 * renames the function every call site imports, and the panel stops compiling.
 * So here it is breaking. A changed id is the same rule with both names in its
 * detail, as oasdiff has no separate rule for it.
 *
 * An id added where there was none is informational, as oasdiff has it. It
 * does rename a generated function once, from its URL-derived name. That is the
 * adoption, and the reason #1132 landed before the panel was written.
 */
function compareOperationId(
  b: Operation,
  a: Operation,
  path: string,
  operation: string,
): SpecChange[] {
  const before = typeof b.operationId === "string" ? b.operationId : undefined;
  const after = typeof a.operationId === "string" ? a.operationId : undefined;
  if (before === after) return [];
  if (before === undefined) {
    return [
      {
        rule: "api-operation-id-added",
        severity: "info",
        path,
        operation,
        detail: `operationId \`${after}\` added`,
      },
    ];
  }
  return [
    {
      rule: "api-operation-id-removed",
      severity: "breaking",
      path,
      operation,
      detail:
        after === undefined
          ? `operationId \`${before}\` removed — a generated client loses the function`
          : `operationId \`${before}\` renamed to \`${after}\` — a generated client renames the function`,
    },
  ];
}

/**
 * An operation as it READS, independent of how the document spells it: every
 * component reference replaced by the component, keys in a stable order.
 *
 * A reference back into a component already being expanded is left as the
 * reference, which is what makes a recursive schema finite — and what makes
 * the inline spelling and the shared one agree: both stop at the same
 * self-reference.
 */
function meaningOf(operation: Operation, spec: Spec): string {
  const expand = (node: unknown, open: ReadonlySet<string>): unknown => {
    if (Array.isArray(node)) return node.map((item) => expand(item, open));
    if (typeof node !== "object" || node === null) return node;
    const ref = (node as Schema).$ref;
    if (typeof ref === "string" && ref.startsWith(COMPONENT_PREFIX)) {
      const name = ref.slice(COMPONENT_PREFIX.length);
      const target = spec.components?.schemas?.[name];
      if (target && !open.has(name)) return expand(target, new Set([...open, name]));
      return node;
    }
    const spelled = in31Spelling(node as Record<string, unknown>);
    return Object.fromEntries(
      Object.keys(spelled)
        .sort()
        .map((key) => [key, expand(spelled[key], open)]),
    );
  };
  return JSON.stringify(expand(operation, new Set()));
}

/**
 * One node's nullability in one spelling (#1122).
 *
 * `nullable: true` beside `type: "string"` and `type: ["string", "null"]` admit
 * the same values, and #1131 moved 54 nodes from the first to the second. Read
 * literally, all 13 operations they sat in were "unclassified — review by hand".
 * Written as 3.1 writes it, and with a union's members in one order, they are
 * the same node. Only a boolean `nullable` is read, so a PROPERTY named
 * `nullable` (whose value is a schema) is left alone.
 */
function in31Spelling(node: Record<string, unknown>): Record<string, unknown> {
  const { nullable, ...rest } = node;
  if (typeof nullable !== "boolean") {
    if (!Array.isArray(node.type)) return node;
    return { ...node, type: [...new Set(node.type as unknown[])].map(String).sort() };
  }
  const types = Array.isArray(rest.type) ? (rest.type as unknown[]) : [rest.type];
  if (!nullable || rest.type === undefined) return rest;
  return { ...rest, type: [...new Set([...types, "null"])].map(String).sort() };
}

const COMPONENT_PREFIX = "#/components/schemas/";

/** Changes of one severity, in report order. */
export const changesOf = (changes: readonly SpecChange[], severity: Severity): SpecChange[] =>
  changes.filter((change) => change.severity === severity);

const line = (row: SpecChange): string =>
  `  ${row.operation} ${row.path} — ${row.detail}  [${row.rule}]`;

/**
 * How many additive rows the runner prints before it counts the rest.
 *
 * Against v1.0.1 the report was about 8 900 additive lines, and the CI log was
 * cut long before the inherited list and the verdict under them (`spec:release`,
 * pipeline 8656). Forty is more than an ordinary branch adds, so its report is
 * the one it always was.
 */
export const INFO_SAMPLE = 40;

/**
 * The report. One line per change, naming the path, the operation and the
 * change — #21 AC2's requirement, and what AC7 means by "legible without
 * opening the diff".
 *
 * With `sample`, an additive section longer than it is counted by rule and
 * shown as its first `sample` rows. Only that section is ever cut: a breaking
 * or an unclassified change is somebody's to read, each one, and so is a break
 * of an experimental operation, which is additive by severity alone and is
 * printed in full ahead of the sample.
 */
export function formatChanges(
  changes: readonly SpecChange[],
  options: { sample?: number } = {},
): string {
  if (changes.length === 0) return "No contract changes.\n";
  const lines: string[] = [];
  const section = (title: string, severity: Severity) => {
    const rows = changesOf(changes, severity);
    if (rows.length === 0) return;
    lines.push(`${title} (${rows.length}):`);
    for (const row of rows) lines.push(line(row));
    lines.push("");
  };
  section("BREAKING", "breaking");
  section("Unclassified — review by hand, not blocking", "unclassified");
  const info = changesOf(changes, "info");
  if (options.sample === undefined || info.length <= options.sample) {
    section("Additive / informational", "info");
    return lines.join("\n");
  }

  const byRule = new Map<string, number>();
  for (const row of info) byRule.set(row.rule, (byRule.get(row.rule) ?? 0) + 1);
  const width = String(info.length).length;
  lines.push(`Additive / informational (${info.length}), by rule:`);
  for (const [rule, count] of [...byRule].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
    lines.push(`  ${String(count).padStart(width)}  ${rule}`);
  }
  const allowed = info.filter((row) => row.detail.endsWith(EXPERIMENTAL_NOTE));
  if (allowed.length > 0) {
    lines.push(`  Of them, breaks of an experimental operation (${allowed.length}), each one:`);
    for (const row of allowed) lines.push(line(row));
  }
  const rest = info.filter((row) => !row.detail.endsWith(EXPERIMENTAL_NOTE));
  const shown = rest.slice(0, options.sample);
  lines.push(
    `  The first ${shown.length} of the ${allowed.length > 0 ? "other " : ""}${rest.length}:`,
  );
  for (const row of shown) lines.push(line(row));
  if (rest.length > shown.length) {
    lines.push(
      `  … and ${rest.length - shown.length} more, not printed. The same command with --all prints every one.`,
    );
  }
  lines.push("");
  return lines.join("\n");
}

/**
 * The breaks set aside by `splitInherited`, each one: they are why the verdict
 * under them counts fewer than a reader of the release's diff would.
 */
export function formatInherited(inherited: readonly SpecChange[]): string {
  if (inherited.length === 0) return "";
  return [
    `Already on the merge base, accepted there and not counted here (${inherited.length}):`,
    ...inherited.map(line),
    "",
    "",
  ].join("\n");
}

/**
 * Which of the changes since a release are this merge request's, and which
 * were already on its merge base (#1417).
 *
 * Against a release, a break `main` accepted and has not released yet shows on
 * every later merge request, whether or not it touches the contract. Those are
 * not that merge request's to answer for: each was accepted, with its label,
 * in the merge request that made it. A breaking change that reads the same
 * against the merge base is inherited; everything else is the branch's own.
 *
 * Only breaking changes are set aside. The rest are printed as they were, and
 * block nothing either way.
 */
export function splitInherited(
  sinceRelease: readonly SpecChange[],
  atMergeBase: readonly SpecChange[],
): { own: SpecChange[]; inherited: SpecChange[] } {
  const key = (c: SpecChange) => [c.rule, c.operation, c.path, c.detail].join("\u0000");
  const there = new Set(atMergeBase.filter((c) => c.severity === "breaking").map(key));
  const own: SpecChange[] = [];
  const inherited: SpecChange[] = [];
  for (const change of sinceRelease) {
    (change.severity === "breaking" && there.has(key(change)) ? inherited : own).push(change);
  }
  return { own, inherited };
}

export interface Verdict {
  readonly exitCode: 0 | 1;
  readonly breaking: SpecChange[];
  readonly summary: string;
}

/**
 * What let a merge request's breaking changes through, if anything (#748).
 *
 * Two labels, because the one label there used to be did two jobs. M61 carried
 * `breaking-change` for a real break the owner approved; M59 carried it for
 * eight spec:diff FALSE POSITIVES (#744) with a description saying it was not a
 * break. Both were right under the old definition, and nothing on the board
 * could tell a change that needs a decision from a tool defect being routed
 * around — two things that ask for opposite responses, where the cheaper one is
 * the one a tired reviewer picks.
 *
 * - `breaking-change` — an owner-approved break. It still passes the gate on its
 *   own: the gate's question is "is this break intended?", and the label is the
 *   recorded answer. Asking for a second label on top would add ceremony and no
 *   information. `docs/api-versioning.md` carries its row.
 * - `gate-override::spec-diff` — the tool is wrong. It passes only when the
 *   merge request CITES the issue recording the defect, so an override is always
 *   traceable to what it routes around and visibly stale once that is fixed.
 */
export type AcceptedBy = "breaking-change" | "false-positive";

/**
 * The line an override must carry, near the top of the description: GitLab
 * hands CI only the first 2 700 characters (`CI_MERGE_REQUEST_DESCRIPTION`).
 */
export const OVERRIDE_CITATION = /spec-diff false positive:\s*#(\d+)/i;

/**
 * Pass or fail — and note that the change list is printed either way.
 *
 * Under either label the gate exits 0 **and still reports** (#21 AC3): a label
 * makes a breaking change a decision somebody recorded, or a defect somebody
 * filed, never one nobody can see. The summary says WHICH, so the review record
 * shows whether the gate was passed by a decision or by a workaround.
 */
export function verdict(
  changes: readonly SpecChange[],
  options: { acceptedBy?: AcceptedBy; description?: string } = {},
): Verdict {
  const breaking = changesOf(changes, "breaking");
  if (breaking.length === 0) {
    return { exitCode: 0, breaking, summary: "No breaking changes." };
  }
  const count = `${breaking.length} breaking change${breaking.length === 1 ? "" : "s"}`;
  if (options.acceptedBy === "breaking-change") {
    return {
      exitCode: 0,
      breaking,
      summary:
        `${count}, accepted as a DECISION: this merge request carries the \`breaking-change\` ` +
        "label, which records an owner-approved break — docs/api-versioning.md carries its row.",
    };
  }
  if (options.acceptedBy === "false-positive") {
    const cited = options.description?.match(OVERRIDE_CITATION);
    if (!cited) {
      return {
        exitCode: 1,
        breaking,
        summary:
          `${count}, under \`gate-override::spec-diff\` with no issue cited. An override must ` +
          "name the spec:diff defect it routes around: put `spec-diff false positive: #<issue>` " +
          "in the first lines of the merge request description (CI sees only its first 2 700 " +
          "characters).",
      };
    }
    return {
      exitCode: 0,
      breaking,
      summary:
        `${count}, passed as a spec:diff FALSE POSITIVE (#${cited[1]}) under ` +
        "`gate-override::spec-diff` — not a break, and not a decision about one.",
    };
  }
  return {
    exitCode: 1,
    breaking,
    summary:
      `${count}. If they are intended, label the merge request \`breaking-change\` — an owner ` +
      "decision, with its row in docs/api-versioning.md. If spec:diff is wrong about them, file " +
      "the defect and label the merge request `gate-override::spec-diff`, citing the issue.",
  };
}
