import { Prisma } from "../../generated/prisma/client.js";
import { BadRequestError } from "../../utils/app-error.js";

/**
 * The public content-list filter engine. Parses a JSON filter (passed as the
 * `filter` query param) into an AND/OR tree of field predicates and compiles it
 * to **parameterized** jsonb SQL over `entries.data`.
 *
 * Injection-safe by construction: field keys and values are ALL bind
 * parameters (`data ->> ${key}` accepts a parameter operand), the operator set
 * is a fixed whitelist, and field keys are additionally checked against the
 * content type's declared fields. Nesting depth and predicate count are bounded.
 *
 * Shape (recursive):
 *   { and: Node[] } | { or: Node[] } | { field, op, value }
 *   op ∈ eq | ne | in | contains | gt | gte | lt | lte   (in → value is an array)
 */

const MAX_DEPTH = 4;
const MAX_PREDICATES = 25;

// Postgres regex (a constant, bound as a parameter) guarding a numeric cast so
// non-numeric rows are excluded instead of erroring.
const NUMERIC_RE = "^-?[0-9]+(\\.[0-9]+)?$";

type Scalar = string | number | boolean;

interface CompileState {
  allowed: ReadonlySet<string>;
  predicates: number;
}

function isScalar(v: unknown): v is Scalar {
  return typeof v === "string" || typeof v === "number" || typeof v === "boolean";
}

function scalarText(v: Scalar): string {
  return typeof v === "string" ? v : String(v);
}

function compileNode(node: unknown, state: CompileState, depth: number): Prisma.Sql {
  if (depth > MAX_DEPTH) {
    throw new BadRequestError({ messageKey: "content.filter_too_deep" });
  }
  if (!node || typeof node !== "object") {
    throw new BadRequestError({ messageKey: "content.filter_invalid_node" });
  }
  const obj = node as Record<string, unknown>;

  if ("and" in obj || "or" in obj) {
    const isAnd = "and" in obj;
    const children = obj[isAnd ? "and" : "or"];
    if (!Array.isArray(children)) {
      throw new BadRequestError({ messageKey: "content.filter_group_array" });
    }
    if (children.length === 0) return Prisma.sql`TRUE`;
    const parts = children.map((child) => compileNode(child, state, depth + 1));
    return Prisma.sql`(${Prisma.join(parts, isAnd ? " AND " : " OR ")})`;
  }

  return compilePredicate(obj, state);
}

function compilePredicate(obj: Record<string, unknown>, state: CompileState): Prisma.Sql {
  if (++state.predicates > MAX_PREDICATES) {
    throw new BadRequestError({ messageKey: "content.filter_too_many" });
  }
  const field = obj.field;
  const op = obj.op;
  if (typeof field !== "string" || !state.allowed.has(field)) {
    throw new BadRequestError({
      messageKey: "content.filter_unknown_field",
      params: { field: String(field) },
    });
  }
  if (typeof op !== "string") {
    throw new BadRequestError({ messageKey: "content.filter_needs_operator" });
  }

  const value = obj.value;
  switch (op) {
    case "eq":
      return Prisma.sql`data ->> ${field} = ${requireScalar(value)}`;
    case "ne":
      return Prisma.sql`data ->> ${field} IS DISTINCT FROM ${requireScalar(value)}`;
    case "contains": {
      const s = requireScalarText(value);
      return Prisma.sql`data ->> ${field} ILIKE ${`%${s}%`}`;
    }
    case "in": {
      if (!Array.isArray(value) || value.length === 0 || !value.every(isScalar)) {
        throw new BadRequestError({ messageKey: "content.filter_in_requires_array" });
      }
      const texts = value.map(scalarText);
      return Prisma.sql`data ->> ${field} IN (${Prisma.join(texts)})`;
    }
    case "gt":
    case "gte":
    case "lt":
    case "lte":
      return compileComparison(field, op, value);
    default:
      throw new BadRequestError({
        messageKey: "content.filter_unknown_operator",
        params: { op },
      });
  }
}

function compileComparison(field: string, op: string, value: unknown): Prisma.Sql {
  if (!isScalar(value) || typeof value === "boolean") {
    throw new BadRequestError({
      messageKey: "content.filter_operator_needs_scalar",
      params: { op },
    });
  }
  // Numbers → guarded numeric compare; strings (e.g. ISO dates) → text compare.
  if (typeof value === "number") {
    switch (op) {
      case "gt":
        return Prisma.sql`data ->> ${field} ~ ${NUMERIC_RE} AND (data ->> ${field})::numeric > ${value}`;
      case "gte":
        return Prisma.sql`data ->> ${field} ~ ${NUMERIC_RE} AND (data ->> ${field})::numeric >= ${value}`;
      case "lt":
        return Prisma.sql`data ->> ${field} ~ ${NUMERIC_RE} AND (data ->> ${field})::numeric < ${value}`;
      default:
        return Prisma.sql`data ->> ${field} ~ ${NUMERIC_RE} AND (data ->> ${field})::numeric <= ${value}`;
    }
  }
  switch (op) {
    case "gt":
      return Prisma.sql`data ->> ${field} > ${value}`;
    case "gte":
      return Prisma.sql`data ->> ${field} >= ${value}`;
    case "lt":
      return Prisma.sql`data ->> ${field} < ${value}`;
    default:
      return Prisma.sql`data ->> ${field} <= ${value}`;
  }
}

function requireScalar(value: unknown): string {
  if (!isScalar(value)) throw new BadRequestError({ messageKey: "content.filter_value_scalar" });
  return scalarText(value);
}

function requireScalarText(value: unknown): string {
  if (typeof value !== "string")
    throw new BadRequestError({ messageKey: "content.filter_contains_string" });
  return value;
}

/**
 * Parse the raw `filter` query string and compile it against the allowed field
 * keys. Returns the SQL predicate, or `null` when there's no filter. Throws
 * {@link BadRequestError} (400) on any malformed input.
 */
export function parseAndCompileFilter(
  raw: string | undefined | null,
  allowedKeys: Set<string>,
): Prisma.Sql | null {
  if (!raw || raw.trim() === "") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new BadRequestError({ messageKey: "content.filter_expected_object" });
  }
  return compileFilterTree(parsed, allowedKeys);
}

/**
 * Compile an already-parsed tree (M44 T44.6b).
 *
 * The half of {@link parseAndCompileFilter} that does not touch JSON, split out
 * so the filter registry can hand it a value it has already parsed and
 * validated against the declaration's schema. The compiler itself — the
 * operator whitelist, the bound depth, the bound predicate count and the fact
 * that every field key and every value is a bind parameter — is unchanged and
 * is still the only thing that builds this SQL.
 */
export function compileFilterTree(tree: unknown, allowedKeys: ReadonlySet<string>): Prisma.Sql {
  const state: CompileState = { allowed: allowedKeys, predicates: 0 };
  return compileNode(tree, state, 1);
}
