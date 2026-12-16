import { ValidationError } from "../../utils/app-error.js";
import type { FieldSurface } from "./types.js";

/**
 * A field whose value is DERIVED, not entered (M58 T58.5, #191).
 *
 * A full name from two parts, a total from lines. It recurs in every CMS, and
 * it is the task in this milestone that can most easily introduce remote code
 * execution — because the natural implementation is to let an author write an
 * expression and to evaluate it.
 *
 * ## D58.1: a closed declarative calculator. No parser, no executable string.
 *
 * `eval`, `new Function`, a template engine with expression support, and any
 * library that reaches the prototype chain are disqualified regardless of
 * convenience. JSONLogic and CEL are both good and are also disqualified, for a
 * softer reason recorded in the milestone: each ships an EXPRESSION LANGUAGE to
 * an author who asked for a full name and a total. Power nobody requested is
 * attack surface and support load in equal measure.
 *
 * What is here instead is the shape `dependsOn` already uses, extended with a
 * fixed operation set over references to sibling fields:
 *
 * ```
 * { op: "concat",   args: [{ field: "first_name" }, " ", { field: "last_name" }] }
 * { op: "sum",      args: [{ field: "hours" }, { field: "extra_hours" }] }
 * { op: "coalesce", args: [{ field: "display_name" }, { field: "legal_name" }] }
 * ```
 *
 * Three operations, and exactly the three D58.1 named. The escalation is cheap
 * and the reverse is not: a closed set migrates into JSONLogic the day a
 * requirement names something it cannot express, because the definitions are
 * data and the translation is mechanical — while taking capability back from
 * authors who have already used it is not a migration at all. **So the record
 * of every requirement this set could not express is part of the deliverable**,
 * and that list, not an opinion, is what promotes the decision.
 *
 * ## Why it cannot be slow, loop, or reach anything
 *
 * There is no string that is ever parsed as code, and there is no construct
 * that repeats: the evaluator is a recursion over a JSON tree with a bounded
 * depth and a bounded node count, and every leaf is either a literal or a
 * lookup in a plain object built by the caller. A hostile definition can be
 * large; it cannot be long-running, because the node budget is checked before
 * the work rather than after.
 */

/** The closed operation set. Adding one is a decision, not a convenience. */
export const COMPUTE_OPS = [
  /**
   * Text, joined. A missing or null input contributes nothing rather than the
   * string "null" (AC 6) — a full name with a missing middle name is a name,
   * not an error, and it must not read "Ada null Lovelace".
   *
   * A LITERAL is never "missing", however blank it looks. The separator in
   * `["first", " ", "last"]` is a single space, and an emptiness test that
   * dropped it would silently produce "AdaLovelace" — which is the first thing
   * anybody writes with this operation, and it is what the test caught.
   */
  "concat",
  /**
   * Numbers, added. A non-numeric input contributes nothing rather than NaN:
   * one unanswered line must not turn a total into "NaN" everywhere it is
   * shown. `sum` over a field whose type is not numeric is refused at
   * DEFINITION write (AC 7), so this case is a missing answer and never a
   * mistyped declaration.
   */
  "sum",
  /** The first input that has an answer. Nothing has one → null (AC 6). */
  "coalesce",
] as const;
export type ComputeOp = (typeof COMPUTE_OPS)[number];

/** A literal, a reference to a sibling field, or a nested computation. */
export type ComputeArg = string | number | boolean | null | { field: string } | FieldComputation;

export interface FieldComputation {
  op: ComputeOp;
  args: ComputeArg[];
}

/**
 * How deep a computation may nest, and how many nodes it may hold.
 *
 * Both bounded, and both checked when the DEFINITION is written rather than
 * when a record is: a budget enforced at record write is a budget somebody
 * discovers by having a save fail, and a definition that cannot be evaluated
 * should never have been stored.
 */
export const MAX_COMPUTE_DEPTH = 4;
export const MAX_COMPUTE_NODES = 64;

function isComputation(value: unknown): value is FieldComputation {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    typeof (value as { op?: unknown }).op === "string" &&
    Array.isArray((value as { args?: unknown }).args)
  );
}

function isFieldRef(value: unknown): value is { field: string } {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    typeof (value as { field?: unknown }).field === "string"
  );
}

/** A stored `computed` column is JSON. This is the only place that decides what is one. */
export function parseComputation(raw: unknown): FieldComputation | null {
  if (!isComputation(raw)) return null;
  if (!(COMPUTE_OPS as readonly string[]).includes(raw.op)) return null;
  const args: ComputeArg[] = [];
  for (const arg of raw.args) {
    if (arg === null || ["string", "number", "boolean"].includes(typeof arg)) {
      args.push(arg);
      continue;
    }
    if (isFieldRef(arg)) {
      args.push({ field: arg.field });
      continue;
    }
    const nested = parseComputation(arg);
    if (nested) args.push(nested);
    // Anything else is dropped rather than carried: a stored definition is JSON
    // and may have been written by hand, and an argument nothing recognises
    // must not reach the evaluator as an opaque object.
  }
  return { op: raw.op, args };
}

/** Every sibling field a computation reads, at any depth. */
export function computationInputs(computation: FieldComputation): string[] {
  const out = new Set<string>();
  const walk = (node: FieldComputation): void => {
    for (const arg of node.args) {
      if (isFieldRef(arg)) out.add(arg.field);
      else if (isComputation(arg)) walk(arg);
    }
  };
  walk(computation);
  return [...out];
}

function nodeCount(computation: FieldComputation): number {
  let count = 1;
  for (const arg of computation.args) {
    count += isComputation(arg) ? nodeCount(arg) : 1;
  }
  return count;
}

function depthOf(computation: FieldComputation): number {
  let deepest = 1;
  for (const arg of computation.args) {
    if (isComputation(arg)) deepest = Math.max(deepest, 1 + depthOf(arg));
  }
  return deepest;
}

/** Is this raw value "no answer"? The same union `isEmptyInput` calls empty. */
function isBlank(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    (typeof value === "string" && value.trim() === "") ||
    (Array.isArray(value) && value.length === 0)
  );
}

/**
 * Evaluate a computation against a record's already-validated values.
 *
 * Pure, total, and bounded. It never throws on data: AC 6 says the result of an
 * expression over a missing or null input is DEFINED, and each operation's
 * answer is written in {@link COMPUTE_OPS}. The only refusals live at
 * definition write, where somebody is present to read them.
 */
export function evaluateComputation(
  computation: FieldComputation,
  values: Record<string, unknown>,
  depth = 0,
): unknown {
  // The runtime belt. `assertComputationValid` already refused a definition
  // that could reach here, so this is the guard against a row written straight
  // to the database — and it returns rather than throws, because a record that
  // is already stored must still be readable.
  if (depth >= MAX_COMPUTE_DEPTH) return null;

  const resolved = computation.args.map((arg) => {
    if (isFieldRef(arg)) return values[arg.field];
    if (isComputation(arg)) return evaluateComputation(arg, values, depth + 1);
    return arg;
  });

  switch (computation.op) {
    case "concat":
      return resolved
        .filter((value) => value !== undefined && value !== null && !Array.isArray(value))
        .map((value) => String(value))
        .join("");
    case "sum": {
      let total = 0;
      for (const value of resolved) {
        const asNumber = typeof value === "number" ? value : Number(value);
        if (typeof value !== "boolean" && !isBlank(value) && Number.isFinite(asNumber)) {
          total += asNumber;
        }
      }
      return total;
    }
    case "coalesce":
      return resolved.find((value) => !isBlank(value)) ?? null;
  }
}

/** One field's declaration, as much of it as the write-time guard needs. */
export interface ComputableField {
  key: string;
  /** The registry type key, for the type check AC 7 asks for. */
  type: string;
  computed?: FieldComputation | null;
}

/** Which registry types `sum` may read. Anything else is a declaration error. */
const NUMERIC_TYPES = new Set(["number"]);

/**
 * A computed definition is valid, and the graph it forms is acyclic
 * (T58.5 AC 4, AC 7).
 *
 * Everything here is refused at DEFINITION write. That is the whole posture of
 * the task: a cycle discovered while saving a record is a request that hangs,
 * and a `sum` over a text field discovered then is a save that fails for a
 * reason the person saving did not cause and cannot fix.
 */
export function assertComputationsValid(
  fields: readonly ComputableField[],
  field = "computed",
  surface: FieldSurface = "content",
): void {
  const byKey = new Map(fields.map((declared) => [declared.key, declared]));
  const fail = (messageKey: string, params: Record<string, string | number>): never => {
    throw new ValidationError({ [field]: messageKey }, { messageKey, params });
  };

  for (const declared of fields) {
    const computation = declared.computed;
    if (!computation) continue;

    if (depthOf(computation) > MAX_COMPUTE_DEPTH) {
      fail("field.computed_too_deep", { key: declared.key, max: MAX_COMPUTE_DEPTH });
    }
    if (nodeCount(computation) > MAX_COMPUTE_NODES) {
      fail("field.computed_too_large", { key: declared.key, max: MAX_COMPUTE_NODES });
    }

    for (const input of computationInputs(computation)) {
      if (input === declared.key) {
        fail("field.computed_self", { key: declared.key });
      }
      if (!byKey.has(input)) {
        fail("field.computed_unknown_input", { key: declared.key, input });
      }
    }

    // AC 7 — a type error is caught HERE, not when somebody saves a record.
    // `sum` is the only operation with an input-type requirement; `concat`
    // stringifies anything and `coalesce` passes a value through.
    if (computation.op === "sum") {
      for (const input of computationInputs(computation)) {
        const source = byKey.get(input);
        if (source && !source.computed && !NUMERIC_TYPES.has(source.type)) {
          fail("field.computed_input_not_numeric", {
            key: declared.key,
            input,
            type: source.type,
            surface,
          });
        }
      }
    }
  }

  // The cycle walk, separate so its message can name the whole ring. "b depends
  // on a" is not actionable when the problem is a → c → b → a.
  const state = new Map<string, "visiting" | "done">();
  const walk = (key: string, trail: string[]): void => {
    const seen = state.get(key);
    if (seen === "done") return;
    if (seen === "visiting") {
      const ring = trail.slice(trail.indexOf(key));
      fail("field.computed_cycle", { cycle: [...ring, key].join(" → ") });
    }
    state.set(key, "visiting");
    const computation = byKey.get(key)?.computed;
    if (computation) {
      for (const input of computationInputs(computation)) walk(input, [...trail, key]);
    }
    state.set(key, "done");
  };
  for (const declared of fields) walk(declared.key, []);
}

/**
 * Computed keys in the order they must be evaluated.
 *
 * A computation may read another computed field, so a single pass in
 * declaration order would read a value that has not been produced yet.
 * Topological, and safe to write as a plain recursion because
 * `assertComputationsValid` already refused every cycle.
 */
export function computationOrder(fields: readonly ComputableField[]): string[] {
  const byKey = new Map(fields.map((declared) => [declared.key, declared]));
  const done = new Set<string>();
  const out: string[] = [];
  const visit = (key: string, guard: number): void => {
    if (done.has(key) || guard > MAX_COMPUTE_NODES) return;
    const computation = byKey.get(key)?.computed;
    if (!computation) {
      done.add(key);
      return;
    }
    done.add(key);
    for (const input of computationInputs(computation)) visit(input, guard + 1);
    out.push(key);
  };
  for (const declared of fields) if (declared.computed) visit(declared.key, 0);
  return out;
}
