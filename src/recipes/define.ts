import type { LocalizedText, RecipeLanguages } from "./localized-text.js";
/**
 * What a recipe's vocabulary is made of, and the rules each part is held to
 * (M76 T76.2, D76.9; M71 T71.8, D71.3).
 *
 * A recipe is data: its envelope (`envelope.schema.json`) is the kernel's, and
 * each step's `kind` is one a unit contributes, whole:
 *
 * - **a step kind** (`recipeStepKinds`): the JSON Schema of its `data`, the
 *   fields that schema has, the models it creates and changes, `find`, which
 *   only reads, and `apply`, which writes through the service the admin API
 *   calls, never around it, as the system in the root organisation;
 * - **a record spec** (`recipeRecords`), from the unit that declares the model:
 *   how removal reads a row a recipe wrote back, what hangs off it, and how it
 *   is taken back. Records are keyed by model, never by kind, so a kind can be
 *   renamed or retired without stranding a row;
 * - **a shared definition** (`recipeSchemaDefs`), `<unit>.<name>`, which a
 *   kind of that unit, or of one that depends on it, refers to.
 *
 * The rules here check each part's shape where it is defined; the rules that
 * relate a part to its unit and to the others (a dotted kind's prefix, what a
 * `$ref` may reach, a created model's `remove`) are checked where the units
 * are composed (`compose.ts`). They check shape, not behaviour: what a kind
 * does is its unit's (D76.9's argument against, kept open).
 */

/** A JSON Schema 2020-12 node, as a unit writes it. */
export type SchemaNode = Readonly<Record<string, unknown>>;

/** Vocabulary kinds share, referred to as `#/$defs/<unit>.<name>`. */
export interface RecipeSchemaDef {
  /** `<unit>.<name>`: `content.entryRef`, `content.menuItem` (which may refer to itself). */
  readonly name: string;
  readonly schema: SchemaNode;
}

/** Removal's own bookkeeping, shared by every model's `dependents`. */
export interface RemovalContext {
  /**
   * `Model:id` of every record of this application not yet walked. A record
   * that was kept leaves the set, so the row it hangs off counts it as
   * somebody else's: deleting a menu must not take a kept item with it.
   */
  readonly ours: ReadonlySet<string>;
}

/** How removal reads back, checks and takes back a row a recipe wrote. One per model. */
export interface RecordSpec {
  /** A Prisma model its unit declares (`contributes.models`); the kernel's for the kernel. */
  readonly model: string;
  /** The row as far as an edit changes it, or null when it is gone. */
  snapshot(id: string): Promise<Record<string, unknown> | null>;
  /** What hangs off the row that this recipe did not make, in words, or null. */
  dependents?(id: string, removal: RemovalContext): Promise<string | null>;
  /** Take back a row a recipe created. Required of a model any kind creates. */
  remove?(id: string, row: Record<string, unknown>): Promise<void>;
  /** Put back a row a recipe changed. Required of a model any kind changes. */
  restore?(id: string, previous: unknown): Promise<void>;
}

/** A row, as the ledger names it. */
export interface FoundRow {
  readonly model: string;
  readonly id: string;
}

/** What a kind reports while it writes, for the ledger. */
export interface StepContext {
  readonly stepKey: string;
  /** The languages the recipe is applied in: the instance's default and every enabled one (#305). */
  readonly languages: RecipeLanguages;
  /**
   * The text per language a recipe gave for a field, by the field's JSON pointer
   * (`/title`), or null where it gave one text. The data already holds the
   * default language's words; a kind whose record holds translations writes the
   * others from this.
   */
  texts(pointer: string): LocalizedText | null;
  /**
   * A row this step created, reported as soon as it exists, so a failure later
   * in the step can take it back. Refused, and the step with it, for a model
   * the kind does not declare it creates.
   */
  created(model: string, id: string): void;
  /** A row this step changed, and what it held before. Refused for a model the kind does not declare it changes. */
  changed(model: string, id: string, previous: unknown): void;
  /** An account's generated password, returned once and never stored. Refused unless the kind is `demoOnly`. */
  credential(email: string, password: string): void;
  /**
   * System roles for an account this step created, below `super_admin`'s
   * level. Refused unless the kind is `demoOnly`, the account is one this step
   * reported created, and every role is under the recipe's ceiling. The grant
   * has no actor to rank, so only the engine holds it, and a kind is handed it
   * rather than importing it: a kind is part of every composition, the app's
   * included, and nothing a request reaches may grant a role unranked.
   */
  grantSystemRoles(userId: string, roleKeys: readonly string[]): Promise<void>;
}

/**
 * A thing a step names, in a space a kind declares (#1270): a content type is
 * `{ space: "contentType", key: "article" }`, a field the type `article` holds
 * is `{ space: "contentType.field:article", key: "summary" }`.
 */
export interface RecipeName {
  readonly space: string;
  readonly key: string;
  /** How a refusal names it: `the field "summary" of the content type "article"`. */
  readonly label?: string;
}

/**
 * What a kind's steps introduce and refer to, by name (#1270). A recipe a
 * model drafted is held to it before anybody sees its plan: every name a step
 * refers to exists on the instance or is introduced by an earlier step, so a
 * draft that invents a content type or a field is refused naming it, rather
 * than planning clean and failing at apply. A kind without it is not checked
 * this way; its own `find` and `apply` still are.
 */
export interface StepNames<D = unknown> {
  /** Each space this kind names things in, said for whoever drafts a recipe: the space's pattern → what it holds. */
  readonly spaces: Readonly<Record<string, string>>;
  /** What the instance already holds, in this kind's spaces. Reads only, bounded by the kind. */
  existing(): Promise<readonly RecipeName[]>;
  /** What a step of this kind introduces, for the steps after it. */
  provides(data: D): readonly RecipeName[];
  /** What a step of this kind refers to, each of which must exist or be introduced before it. */
  refers(data: D): readonly RecipeName[];
}

/** One kind of step: what its data is, what it writes, and how. */
export interface StepKind<D = unknown> {
  /** `setting`, `product`; one from outside the core is dotted, its unit first (`booking.service`). */
  readonly kind: string;
  /** The schema of the step's `data`, whose `description` says what the kind writes. */
  readonly schema: SchemaNode;
  /** Every property `data` may carry (`fieldsOf<D>()([...])`), held to `schema` both ways. */
  readonly fields: readonly string[];
  /** The models a step of this kind may create, and those it may change. */
  readonly creates: readonly string[];
  readonly changes: readonly string[];
  /**
   * Why only a recipe marked `demo` may hold it, completing "…, which only a
   * recipe marked "demo": true may do". Also what lets it hand back a credential.
   */
  readonly demoOnly?: string;
  /** It changes a row expected to exist (a setting, a feature), so finding it is not a conflict. */
  readonly changesExisting?: true;
  /**
   * The row already holding the step's natural key, or null. Reads only.
   *
   * Throws `RecipeStepError` when the step could never apply (a setting that
   * does not exist, a secret, an address that is not reserved). A reference to
   * something an EARLIER step creates is not checked here: it does not exist
   * until that step runs.
   */
  find(data: D): Promise<FoundRow | null>;
  /** Writes through the service the admin API calls, and reports each row the moment it exists. */
  apply(data: D, context: StepContext): Promise<void>;
  /** The names its steps introduce and refer to, which a drafted recipe is held to (#1270). */
  readonly names?: StepNames<D>;
}

/**
 * A list of every key of `T`, checked by the compiler both ways: a key
 * missing from the list, or one `T` does not have, is a type error.
 */
export function fieldsOf<T>() {
  return <const K extends readonly (keyof T)[]>(
    keys: K & ([Exclude<keyof T, K[number]>] extends [never] ? unknown : never),
  ): K => keys;
}

/** Kinds somebody might try, and why none exists: a recipe is data. */
export const NEVER_A_KIND: ReadonlySet<string> = new Set([
  "sql",
  "code",
  "script",
  "shell",
  "http",
  "fetch",
  "url",
  "file",
  "php",
]);

/** 🔒 A property a password, code or a URL to fetch could travel in (T71.7). */
export const FORBIDDEN_PROPERTIES: ReadonlySet<string> = new Set([
  "password",
  "passwordhash",
  "sql",
  "code",
  "script",
  "url",
  "fetch",
  "command",
]);

/**
 * K1: a camelCase word, or a unit's id (snake_case, as `defineModule` has it),
 * a dot and one.
 */
const KIND_ID = /^(?:[a-z][a-z0-9_]*\.)?[a-z][a-zA-Z0-9]*$/;
const KIND_ID_MAX = 60;
/** D1: `<unit>.<name>`. */
const DEF_NAME = /^[a-z][a-z0-9_]*\.[a-z][a-zA-Z0-9]*$/;
const MODEL_NAME = /^[A-Z][A-Za-z0-9]*$/;

/**
 * Keywords a fragment may not use: it is one node of the composed document,
 * and its vocabulary lives in `recipeSchemaDefs`, where the composition sees
 * what it refers to. `patternProperties` would match every key it is given
 * with a pattern nothing bounds.
 */
const NOT_IN_A_FRAGMENT = [
  "$id",
  "$schema",
  "$anchor",
  "$dynamicAnchor",
  "$dynamicRef",
  "$defs",
  "definitions",
  "patternProperties",
];

type Node = Record<string, unknown>;
const isNode = (value: unknown): value is Node =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** The node's `type`, as a list. */
const typesOf = (node: Node): readonly string[] =>
  Array.isArray(node.type)
    ? (node.type as string[])
    : typeof node.type === "string"
      ? [node.type]
      : [];

/**
 * K4 over one fragment: every problem, each at its JSON pointer in the
 * fragment. `branch` is true for the node of an `if`, a `then` or an `else`,
 * which selects, or adds to the node it sits in, rather than standing for a
 * value; what it holds is held to the rules as any other node is.
 */
export function shapeProblems(schema: unknown, at = "", branch = false): string[] {
  if (!isNode(schema)) return typeof schema === "boolean" ? [] : [`${at || "/"} is not a schema`];
  const node = schema;
  const here = at || "/";
  const problems: string[] = [];
  for (const keyword of NOT_IN_A_FRAGMENT) {
    if (keyword in node) problems.push(`${here} uses "${keyword}", which a fragment may not`);
  }
  const types = typesOf(node);
  if (!branch) {
    // K4a: an object is closed, or a map bounded in size.
    if (
      types.includes("object") &&
      node.additionalProperties !== false &&
      node.unevaluatedProperties !== false &&
      typeof node.maxProperties !== "number"
    ) {
      problems.push(`${here} is an object open to any property; close it, or bound it`);
    }
    // K4b: a string is bounded, unless it is one of a list.
    if (
      types.includes("string") &&
      typeof node.maxLength !== "number" &&
      !("enum" in node) &&
      !("const" in node)
    ) {
      problems.push(`${here} is a string with no maxLength`);
    }
    // K4c: an array is bounded.
    if (types.includes("array") && typeof node.maxItems !== "number") {
      problems.push(`${here} is an array with no maxItems`);
    }
  }
  // K4d: a pattern runs on untrusted text, so its input is bounded (Ajv's ReDoS advice).
  if ("pattern" in node && typeof node.maxLength !== "number") {
    problems.push(`${here} has a pattern and no maxLength`);
  }
  // K4e: no field a password, code or a URL to fetch could travel in.
  for (const name of [
    ...Object.keys(isNode(node.properties) ? node.properties : {}),
    ...(Array.isArray(node.required) ? (node.required as unknown[]).map(String) : []),
  ]) {
    if (FORBIDDEN_PROPERTIES.has(name.toLowerCase())) {
      problems.push(`${here} has the property "${name}", which a recipe never carries`);
    }
  }
  // K4f's first half; which definitions it may name is the composition's.
  if (typeof node.$ref === "string" && !node.$ref.startsWith("#/$defs/")) {
    problems.push(`${here} refers to "${node.$ref}"; a fragment refers only to #/$defs/<name>`);
  }

  const walk = (child: unknown, path: string, isBranch = false) =>
    problems.push(...shapeProblems(child, path, isBranch));
  if (isNode(node.properties)) {
    for (const [name, child] of Object.entries(node.properties)) {
      walk(child, `${at}/properties/${name}`);
    }
  }
  for (const keyword of [
    "items",
    "additionalProperties",
    "unevaluatedProperties",
    "propertyNames",
    "contains",
  ]) {
    if (isNode(node[keyword])) walk(node[keyword], `${at}/${keyword}`);
  }
  for (const keyword of ["anyOf", "oneOf", "allOf", "prefixItems"]) {
    const list = node[keyword];
    if (Array.isArray(list)) {
      list.forEach((child, index) => walk(child, `${at}/${keyword}/${index}`));
    }
  }
  for (const keyword of ["if", "then", "else"]) {
    if (node[keyword] !== undefined) walk(node[keyword], `${at}/${keyword}`, true);
  }
  // `not` accepts nothing it describes, so it stands for no value.
  return problems;
}

/** Every `$ref` in a fragment, with its JSON pointer. */
export function refsOf(schema: unknown, at = ""): Array<[string, string]> {
  if (Array.isArray(schema)) {
    return schema.flatMap((child, index) => refsOf(child, `${at}/${index}`));
  }
  if (!isNode(schema)) return [];
  const own: Array<[string, string]> =
    typeof schema.$ref === "string" ? [[at || "/", schema.$ref]] : [];
  return [
    ...own,
    ...Object.entries(schema).flatMap(([key, child]) =>
      key === "enum" || key === "const" || key === "examples" ? [] : refsOf(child, `${at}/${key}`),
    ),
  ];
}

/** K5: a kind's data fields, as its schema has them: its properties, and those its branches add. */
export function schemaFields(schema: SchemaNode): string[] {
  const propertiesOf = (node: unknown) =>
    isNode(node) && isNode(node.properties) ? Object.keys(node.properties) : [];
  const branches = [...(Array.isArray(schema.allOf) ? (schema.allOf as unknown[]) : []), schema]
    .filter(isNode)
    .flatMap((node) => [...propertiesOf(node.then), ...propertiesOf(node.else)]);
  return [...new Set([...propertiesOf(schema), ...branches])].sort();
}

function assertModels(what: string, models: unknown): void {
  if (
    !Array.isArray(models) ||
    models.some((model) => typeof model !== "string" || !MODEL_NAME.test(model))
  ) {
    throw new Error(`${what} is a list of Prisma model names.`);
  }
  if (new Set(models).size !== models.length) throw new Error(`${what} names a model twice.`);
}

/**
 * Validate and freeze one step kind: its id (K1), its data schema's shape
 * (K4), its fields against that schema both ways (K5), and its parts (K7).
 */
export function defineStepKind<D>(kind: StepKind<D>): StepKind {
  const id = kind.kind;
  if (typeof id !== "string" || !KIND_ID.test(id) || id.length > KIND_ID_MAX) {
    throw new Error(
      `A step kind is a camelCase word, or its unit's id, a dot and one, in at most ` +
        `${KIND_ID_MAX} characters: "${String(id)}".`,
    );
  }
  if (NEVER_A_KIND.has(id.toLowerCase())) {
    throw new Error(
      `"${id}" is never a step kind: a recipe is data, and runs no code, SQL or request.`,
    );
  }
  if (!isNode(kind.schema) || !typesOf(kind.schema).includes("object")) {
    throw new Error(`The step kind "${id}" has no object schema for its data.`);
  }
  const shape = shapeProblems(kind.schema);
  if (shape.length > 0) {
    throw new Error(`The data schema of "${id}" breaks the kernel's rules: ${shape.join("; ")}.`);
  }
  const inSchema = schemaFields(kind.schema);
  const listed = [...kind.fields].sort();
  const onlySchema = inSchema.filter((field) => !listed.includes(field));
  const onlyFields = listed.filter((field) => !inSchema.includes(field));
  if (onlySchema.length > 0 || onlyFields.length > 0 || new Set(listed).size !== listed.length) {
    throw new Error(
      [
        `The fields of "${id}" and its schema disagree:`,
        ...(onlySchema.length > 0 ? [`only the schema has ${onlySchema.join(", ")}`] : []),
        ...(onlyFields.length > 0 ? [`only the fields have ${onlyFields.join(", ")}`] : []),
        ...(new Set(listed).size !== listed.length ? ["a field is listed twice"] : []),
      ].join(" "),
    );
  }
  assertModels(`What "${id}" creates`, kind.creates);
  assertModels(`What "${id}" changes`, kind.changes);
  if (kind.creates.length + kind.changes.length === 0) {
    throw new Error(`The step kind "${id}" creates and changes nothing.`);
  }
  if (
    kind.demoOnly !== undefined &&
    (typeof kind.demoOnly !== "string" || kind.demoOnly.trim() === "")
  ) {
    throw new Error(`The demoOnly of "${id}" says, in words, what it does as somebody.`);
  }
  if (typeof kind.find !== "function" || typeof kind.apply !== "function") {
    throw new Error(`The step kind "${id}" needs find and apply.`);
  }
  if (
    kind.names !== undefined &&
    (typeof kind.names.spaces !== "object" ||
      typeof kind.names.existing !== "function" ||
      typeof kind.names.provides !== "function" ||
      typeof kind.names.refers !== "function")
  ) {
    throw new Error(`The names of "${id}" need spaces, existing, provides and refers.`);
  }
  return Object.freeze({
    ...kind,
    fields: Object.freeze([...kind.fields]),
    creates: Object.freeze([...kind.creates]),
    changes: Object.freeze([...kind.changes]),
  });
}

/** Validate and freeze one record spec. */
export function defineRecordSpec(spec: RecordSpec): RecordSpec {
  if (typeof spec.model !== "string" || !MODEL_NAME.test(spec.model)) {
    throw new Error(`A record spec names a Prisma model: "${String(spec.model)}".`);
  }
  if (typeof spec.snapshot !== "function") {
    throw new Error(`The record spec of ${spec.model} has no snapshot to read a row back with.`);
  }
  for (const part of ["dependents", "remove", "restore"] as const) {
    if (spec[part] !== undefined && typeof spec[part] !== "function") {
      throw new Error(`The ${part} of the record spec of ${spec.model} is not a function.`);
    }
  }
  return Object.freeze({ ...spec });
}

/** Validate and freeze one shared definition (D1, and K4 over its schema). */
export function defineRecipeSchemaDef(def: RecipeSchemaDef): RecipeSchemaDef {
  if (typeof def.name !== "string" || !DEF_NAME.test(def.name)) {
    throw new Error(`A recipe schema definition is named <unit>.<name>: "${String(def.name)}".`);
  }
  const shape = shapeProblems(def.schema);
  if (shape.length > 0) {
    throw new Error(`The definition "${def.name}" breaks the kernel's rules: ${shape.join("; ")}.`);
  }
  return Object.freeze({ ...def });
}

/** The unit a dotted kind or definition names first; undefined for an undotted kind. */
export const prefixOf = (name: string): string | undefined =>
  name.includes(".") ? name.slice(0, name.indexOf(".")) : undefined;
