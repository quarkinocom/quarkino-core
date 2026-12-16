import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import { modelsDeclaredBy } from "../data/models/known.js";
import { Prisma } from "../generated/prisma/browser.js";
import { KERNEL_ID } from "../modules/define.js";
import type { CompositionUnit } from "../modules/types.js";
import {
  prefixOf,
  refsOf,
  type RecipeSchemaDef,
  type SchemaNode,
  type StepKind,
} from "./define.js";
import envelope from "./envelope.schema.json" with { type: "json" };
import type { Recipe } from "./types.js";

/**
 * A recipe's vocabulary, composed (M76 T76.2, D76.9): the kernel's envelope
 * with the definitions and step kinds the units contribute, and the rules
 * that relate each part to its unit and to the others.
 *
 * The document is one JSON Schema 2020-12, as T71.7 chose: `kind` dispatches
 * to its data schema with `if`/`then` on a `const`, which validates anywhere,
 * rather than Ajv's `discriminator`, which is OpenAPI's. It is built from every
 * unit the process knows, enabled or not (D76.4), so a disabled module's
 * recipe validates, and plans as blocked; and it is compiled once per set of
 * those parts, since Ajv is "optimized for … schema compilation happens only
 * once and validation happens multiple times"
 * ([Ajv, managing schemas](https://ajv.js.org/guide/managing-schemas.html)).
 *
 * The rules here are D76.9's that need the units: a dotted kind or definition
 * begins with its unit's id, a `$ref` reaches only the kernel's definitions or
 * those of a unit the fragment's own depends on, every model a kind creates
 * or changes has a record spec that takes it back, and a record spec is for a
 * model its unit declares.
 */

const addFormats = ((addFormatsModule as unknown as { default?: unknown }).default ??
  addFormatsModule) as (ajv: Ajv2020) => void;

// Strict about the schema's own keywords, so a typo in a fragment fails to
// compile (K3). Not about types beside applicators (`if` without `type`) or
// `required` naming a property an `if`/`then` branch defines: both are how a
// tagged union is written in portable 2020-12.
const AJV_OPTIONS = {
  allErrors: true,
  strict: true,
  strictTypes: false,
  strictRequired: false,
  allowUnionTypes: true,
  verbose: true,
} as const;

type Unit = Pick<CompositionUnit, "id" | "contributes"> &
  Partial<Pick<CompositionUnit, "dependsOn">>;

/** The envelope's own nodes, which no fragment names. */
const ENVELOPE_ONLY = new Set(["input", "step"]);

/** The kernel's definitions every fragment may name: `key`, `slug`, `locale`, `amountMinor`, … */
export const COMMON_DEFS: ReadonlySet<string> = new Set(
  Object.keys(envelope.$defs).filter((name) => !ENVELOPE_ONLY.has(name)),
);

/** The `$defs` entry a kind's data schema is placed at. */
export const kindDef = (kind: string) => `kind-${kind}`;

/**
 * The envelope with these definitions and kinds, in their order: the document
 * a recipe is validated against where exactly these are known.
 *
 * A step's `kind` dispatches to its data schema. A step not marked `optional`
 * names a kind among these, or is refused by name; an optional one of a kind
 * nobody here contributes is held to the envelope alone, and skipped, so its
 * data is never handed to code (D76.9).
 */
export function recipeDocument(
  defs: readonly RecipeSchemaDef[],
  kinds: readonly StepKind[],
): SchemaNode {
  const document = structuredClone(envelope) as unknown as {
    $defs: Record<string, Record<string, unknown>>;
  } & Record<string, unknown>;
  const ids = kinds.map((kind) => kind.kind);
  document.$defs.step!.allOf = [
    ...ids.map((id) => ({
      if: { properties: { kind: { const: id } } },
      then: { properties: { data: { $ref: `#/$defs/${kindDef(id)}` } } },
    })),
    {
      if: { properties: { optional: { const: true } }, required: ["optional"] },
      else: { properties: { kind: ids.length > 0 ? { enum: ids } : false } },
    },
  ];
  for (const def of defs) document.$defs[def.name] = structuredClone(def.schema);
  for (const kind of kinds) document.$defs[kindDef(kind.kind)] = structuredClone(kind.schema);
  return document;
}

/** A composed document, and Ajv's validator for it. */
export interface ComposedSchema {
  readonly document: SchemaNode;
  readonly check: ValidateFunction<Recipe>;
}

/** An object's identity as a number, for a key over several of them. */
const identities = new WeakMap<object, number>();
let issued = 0;
const identityOf = (entry: object) => {
  let id = identities.get(entry);
  if (id === undefined) {
    id = issued += 1;
    identities.set(entry, id);
  }
  return id;
};

/**
 * The documents compiled in this process, by the identity of their parts: the
 * definitions and kinds are frozen objects of their units, the same in every
 * composition that composes those units. A test file composes a few sets, and
 * a process one or two; the oldest goes past a handful.
 */
const compiled = new Map<string, ComposedSchema>();
const COMPILED_KEPT = 16;

function compile(document: SchemaNode): ValidateFunction<Recipe> {
  // An instance per document, so a set nobody composes any more is not kept
  // alive in one instance's cache.
  const ajv = new Ajv2020(AJV_OPTIONS);
  addFormats(ajv);
  return ajv.compile<Recipe>(document);
}

/**
 * The document for these parts, compiled (K3): once per set of them. A
 * fragment that does not compile, with the kernel's options, is refused
 * naming its kind or definition.
 */
export function composedSchema(
  defs: readonly RecipeSchemaDef[],
  kinds: readonly StepKind[],
): ComposedSchema {
  const key = `${defs.map(identityOf).join(",")}|${kinds.map(identityOf).join(",")}`;
  const found = compiled.get(key);
  if (found) return found;
  const document = recipeDocument(defs, kinds);
  let check: ValidateFunction<Recipe>;
  try {
    check = compile(document);
  } catch (error) {
    throw new Error(
      `${culpritOf(defs, kinds) ?? "The recipe schema"} does not compile: ${(error as Error).message}`,
      {
        cause: error,
      },
    );
  }
  const composed = Object.freeze({ document, check });
  if (compiled.size >= COMPILED_KEPT) compiled.delete(compiled.keys().next().value!);
  compiled.set(key, composed);
  return composed;
}

/** Which part a document that does not compile fails on: each kind, alone with every definition. */
function culpritOf(
  defs: readonly RecipeSchemaDef[],
  kinds: readonly StepKind[],
): string | undefined {
  const compiles = (someKinds: readonly StepKind[]) => {
    try {
      compile(recipeDocument(defs, someKinds));
      return true;
    } catch {
      return false;
    }
  };
  if (!compiles([]))
    return `One of the definitions ${defs.map((def) => `"${def.name}"`).join(", ")}`;
  const kind = kinds.find((candidate) => !compiles([candidate]));
  return kind ? `The data schema of "${kind.kind}"` : undefined;
}

/** A unit, the kernel, and every unit it depends on, directly or not. */
export function reachOf(unit: Unit, known: readonly Unit[]): ReadonlySet<string> {
  const byId = new Map(known.map((candidate) => [candidate.id, candidate]));
  const reach = new Set([unit.id, KERNEL_ID]);
  const stack = [...(unit.dependsOn ?? [])];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (reach.has(id)) continue;
    reach.add(id);
    stack.push(...(byId.get(id)?.dependsOn ?? []));
  }
  return reach;
}

/** The unit that contributes each definition, among `known`. */
function definitionOwners(known: readonly Unit[]): ReadonlyMap<string, string> {
  return new Map(
    known.flatMap((unit) =>
      (unit.contributes.recipeSchemaDefs ?? []).map((def) => [def.name, unit.id] as const),
    ),
  );
}

/** K4f: every `$ref` in `schema` names a common definition, or one `reach` may name. */
function refProblem(
  schema: SchemaNode,
  reach: ReadonlySet<string>,
  owners: ReadonlyMap<string, string>,
  unitId: string,
): string | undefined {
  for (const [at, ref] of refsOf(schema)) {
    const name = ref.slice("#/$defs/".length);
    if (COMMON_DEFS.has(name)) continue;
    const owner = owners.get(name);
    if (owner === undefined) return `refers at ${at} to "${ref}", which no unit known here defines`;
    if (!reach.has(owner)) {
      return (
        `refers at ${at} to "${ref}", which "${owner}" defines and "${unitId}" does not ` +
        "depend on"
      );
    }
  }
  return undefined;
}

/**
 * D1 and K4f for the definitions `units` contribute: each is named for its
 * unit, and refers only to what that unit may reach.
 */
export function assertRecipeSchemaDefs(units: readonly Unit[], known: readonly Unit[]): void {
  const owners = definitionOwners(known);
  for (const unit of units) {
    const reach = reachOf(unit, known);
    for (const def of unit.contributes.recipeSchemaDefs ?? []) {
      if (prefixOf(def.name) !== unit.id) {
        throw new Error(
          `"${unit.id}" defines "${def.name}", whose name begins with "${prefixOf(def.name)}". ` +
            "A definition is named for the unit that contributes it.",
        );
      }
      const problem = refProblem(def.schema, reach, owners, unit.id);
      if (problem) throw new Error(`"${unit.id}" defines "${def.name}", which ${problem}.`);
    }
  }
}

/**
 * R1 for the record specs `units` contribute: each is for a model the schema
 * has and its unit declares, or, from the kernel, one no module declares.
 * `inSchema` is the schema's model list, which a test widens with a model of
 * its own, as the data registries' tests do.
 */
export function assertRecipeRecords(
  units: readonly Unit[],
  known: readonly Unit[],
  inSchema: (model: string) => boolean = (model) => Object.hasOwn(Prisma.ModelName, model),
): void {
  const declaredBy = new Map(
    modelsDeclaredBy(known).map(({ owner, declaration }) => [declaration.model, owner] as const),
  );
  for (const unit of units) {
    for (const spec of unit.contributes.recipeRecords ?? []) {
      if (!inSchema(spec.model)) {
        throw new Error(
          `"${unit.id}" takes back rows of ${spec.model}, a model the schema does not have.`,
        );
      }
      const owner = declaredBy.get(spec.model) ?? KERNEL_ID;
      if (owner !== unit.id) {
        throw new Error(
          `"${unit.id}" takes back rows of ${spec.model}, which ` +
            `${owner === KERNEL_ID ? "is the kernel's" : `"${owner}" declares`}. A model's rows ` +
            "are read back and taken back by the unit that declares it.",
        );
      }
    }
  }
}

/**
 * K1's prefix, K4f and K6 for the kinds `units` contribute, among the units
 * the process knows; then the document of every known part, compiled (K3).
 */
export function assertRecipeStepKinds(units: readonly Unit[], known: readonly Unit[]): void {
  const owners = definitionOwners(known);
  const specs = new Map(
    known.flatMap((unit) =>
      (unit.contributes.recipeRecords ?? []).map(
        (spec) => [spec.model, { owner: unit.id, spec }] as const,
      ),
    ),
  );
  for (const unit of units) {
    const reach = reachOf(unit, known);
    for (const kind of unit.contributes.recipeStepKinds ?? []) {
      const refused = (why: string) =>
        new Error(`"${unit.id}" contributes the step kind "${kind.kind}", which ${why}.`);
      const prefix = prefixOf(kind.kind);
      if (prefix !== undefined && prefix !== unit.id) {
        throw refused(
          `begins with "${prefix}": a dotted kind begins with the id of the unit that contributes it`,
        );
      }
      const problem = refProblem(kind.schema, reach, owners, unit.id);
      if (problem) throw refused(problem);
      const takesBack = (model: string, part: "remove" | "restore", verb: string) => {
        const found = specs.get(model);
        if (!found || !reach.has(found.owner)) {
          throw refused(
            `${verb} ${model}, and no unit it reaches takes rows of ${model} back. Contribute its ` +
              "record spec, or depend on the unit that does",
          );
        }
        if (typeof found.spec[part] !== "function") {
          throw refused(
            `${verb} ${model}, and the record spec "${found.owner}" contributes for it has no ` +
              `${part}: a removal would report the row taken back and leave it`,
          );
        }
      };
      for (const model of kind.creates) takesBack(model, "remove", "creates");
      for (const model of kind.changes) takesBack(model, "restore", "changes");
    }
  }
  // Compiled where every known unit is composed: the composition of the
  // enabled ones is always composed beside it (`composeUnits`), and would
  // compile the same document a second time.
  const composed = new Set(units.map((unit) => unit.id));
  if (known.every((unit) => composed.has(unit.id))) {
    composedSchema(
      known.flatMap((unit) => unit.contributes.recipeSchemaDefs ?? []),
      known.flatMap((unit) => unit.contributes.recipeStepKinds ?? []),
    );
  }
}
