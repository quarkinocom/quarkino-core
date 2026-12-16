import type { FieldComputation } from "./compute.js";
/**
 * What a field type IS (M35 T35.1b).
 *
 * Four systems each answered this separately — content, forms, spec sheets and
 * settings — with four enums, four validators and four option shapes. The
 * inventory in `docs/field-registry.md` reads all four out of the code and maps
 * them onto **nineteen** types; these are the interfaces those nineteen are
 * declared against.
 */

/**
 * The shape a value is STORED as, independent of how it is edited.
 *
 * Declared per type so a future move to typed columns for searchable fields
 * stays possible without touching every surface. Quark stores answers in
 * `value_string` / `value_integer` / `option_id` columns and indexes well;
 * we store JSON and query simply. Neither is wrong, and the choice is only
 * reversible while every type says which primitive it really is.
 */
export const FIELD_KINDS = [
  "string",
  "number",
  "boolean",
  "date",
  /** An id pointing at another row — a reference, a term, an asset. */
  "reference",
  /** An ordered list of one of the above. */
  "list",
  /** An object, or a list of objects, with its own declared sub-fields. */
  "structured",
] as const;
export type FieldKind = (typeof FIELD_KINDS)[number];

/** The five surfaces that draw from the registry. */
export const FIELD_SURFACES = ["content", "form", "spec", "setting", "profile"] as const;
export type FieldSurface = (typeof FIELD_SURFACES)[number];

/**
 * The surfaces whose storage keeps a field's type as text (M72 T72.3): the only
 * ones a type from outside the kernel can be offered on. Content, form and spec
 * fields store an enum of the kernel's types, and a setting's type is its
 * definition's, in code.
 */
export const OPEN_FIELD_SURFACES: readonly FieldSurface[] = ["profile"];

/**
 * How strictly a type reads its input (`docs/field-registry.md` D1).
 *
 * The spec validator refuses a numeric string where content, forms and settings
 * coerce it, and says so in a comment. That difference decides what an existing
 * caller may send, so it is preserved — but as a property of the DEFINITION, not
 * of the surface, because a surface-specific branch inside the engine is exactly
 * what this milestone exists to remove.
 */
export const STRICTNESS = ["strict", "coercing"] as const;
export type Strictness = (typeof STRICTNESS)[number];

/**
 * What a non-required, unprovided value writes (D4).
 *
 * Three systems answer differently and each answer is a stored shape: content
 * writes `null` (and `false` for a boolean), specs omit the key entirely, and
 * settings write `null`. Changing any of them rewrites live data, so the type
 * declares which it does.
 */
export const EMPTY_POLICIES = ["null", "omit", "false"] as const;
export type EmptyPolicy = (typeof EMPTY_POLICIES)[number];

/**
 * What a DUPLICATE does with a value of this type (M45 T45.1b).
 *
 * Declared per type, and required, because the alternative is the Quark
 * precedent: `PostReplicationService.fillFeaturesData` delegates to one private
 * method per feature, so a feature added without its method is silently absent
 * from every copy — no error, no failing test, and a duplicate that looks
 * finished. A registry with a boot-time guard makes forgetting impossible
 * rather than merely unlikely.
 *
 * The vocabulary is closed. `regenerate` is declared by no type today and is
 * still a member with a user: it is the EFFECTIVE behaviour of a field instance
 * marked `shared` + `unique`, whose value identifies one thing (a reference
 * code) and so cannot travel to a second one. The copier resolves the instance
 * override first and the type's declaration second.
 */
export const FIELD_COPY_BEHAVIOURS = [
  /** The stored value travels unchanged. */
  "value",
  /** The copy starts without one; a fresh value is minted on write. */
  "regenerate",
  /**
   * The value names another row. The copy points at the SAME row — unless that
   * row is being copied in the same operation, in which case it is re-pointed
   * at the copy, so a duplicated subtree is its own subtree rather than a
   * second view of the source's.
   */
  "reference",
  /**
   * The value names an ASSET, and the copy points at the same one. Duplicating
   * the file would multiply storage for a gallery-heavy entry and hand the
   * operator two originals to keep in step.
   */
  "share",
  /** The copy gets none. */
  "skip",
] as const;
export type FieldCopyBehaviour = (typeof FIELD_COPY_BEHAVIOURS)[number];

/**
 * Whether a value of this type may be TRANSLATED, and how (M45 T45.2b).
 *
 * #101 says it plainly: translatability is declared, not guessed. A slug, a
 * reference and a numeric field each need a different answer, and a field
 * marked `never_send` must never reach a provider at all — which is a data
 * egress control, so guessing it is the wrong kind of mistake to be able to
 * make.
 *
 * `slug` is declared by no type today for the same reason `regenerate` is not:
 * an entry's slug is a column rather than a field, and the translation job
 * addresses it by name. It is a member because a per-field override may name
 * it, and because leaving it out would mean the job's own vocabulary and the
 * registry's disagreed.
 */
export const FIELD_TRANSLATABILITY = [
  /** Prose. Sent as text. */
  "text",
  /** Markup. The TEXT NODES are sent and the tags are put back untouched. */
  "rich_text",
  /** Holds other fields; each answers for itself through its own declaration. */
  "structured",
  /** A machine address, handled by the configured slug rule rather than as prose. */
  "slug",
  /** Carried unchanged — a number, a date, an address, a reference, an asset. */
  "copy",
  /** Never leaves the system. Absolute, and a per-field override cannot widen it. */
  "never_send",
] as const;
export type FieldTranslatability = (typeof FIELD_TRANSLATABILITY)[number];

/**
 * How restrictive each answer is, so an override can only ever narrow.
 *
 * A per-field override exists because a content type occasionally needs one
 * field held back that its type would happily send. It must not be able to work
 * the other way: widening `never_send` from configuration would put the egress
 * control in the hands of whoever edits a content type.
 */
export const TRANSLATABILITY_RANK: Readonly<Record<FieldTranslatability, number>> = {
  text: 0,
  rich_text: 0,
  structured: 0,
  slug: 1,
  copy: 2,
  never_send: 3,
};

/**
 * What a type needs resolved from the database before it can validate (D10).
 *
 * The engine performs no I/O — that is what makes all four current validators
 * unit-testable, and it is kept. A type that needs to know whether an asset
 * exists declares it, and a surface that cannot supply the resolver may not
 * allow the type.
 */
export const FIELD_RESOLVERS = ["assets", "references"] as const;
export type FieldResolver = (typeof FIELD_RESOLVERS)[number];

/** Everything a type may need pre-resolved, supplied by the caller. */
export interface FieldResolution {
  /** Asset id → kind. An id that is absent did not exist. */
  assetKinds: Map<string, string>;
  /** Entry id → its content type's key. Absent means it did not resolve. */
  referenceTypes: Map<string, string>;
}

/** A refusal names a message key, never an English sentence (M27). */
export interface FieldRejection {
  ok: false;
  messageKey: string;
  params?: Record<string, string | number>;
  /**
   * Nested failures, keyed by a path relative to this field (`[0].question`).
   *
   * A structured type holds other fields, and reporting only the first failure
   * would make an operator fix a repeatable group one save at a time. The
   * content engine already returns a path-keyed map and this is how that
   * survives the port.
   */
  children?: Record<string, { messageKey: string; params?: Record<string, string | number> }>;
}

export type FieldValueResult = { ok: true; value: unknown } | FieldRejection;

/**
 * What a condition may compare against (M58 T58.2, #188).
 *
 * The sale-rules vocabulary unchanged (`SaleValue`), because this task is the
 * promotion of a mechanism that already works rather than the invention of one.
 */
export type FieldConditionValue = string | number | boolean | string[] | null;

/**
 * A field is shown only while another field holds a particular value
 * (M58 T58.2, #188).
 *
 * ## Why equality and nothing else
 *
 * `SaleFieldDependency { field, equals }` has served the whole sale-rules panel
 * suite with equality alone, and T58.2's risk line is explicit that the
 * pressure to generalise into an expression language arrives immediately and
 * must be refused until a requirement points at it. An expression language is
 * also a second place that knows what a field is — a parser, a set of operators
 * and their coercions — which is what this milestone exists to stop growing.
 *
 * ## What it is NOT
 *
 * 🔒 Not access control. Hiding is presentation: the engine refuses to WRITE a
 * hidden field, and no read path consults this. A value already stored in a
 * field that later became hidden is still returned to anyone entitled to read
 * it — see {@link FieldSpec.visibleWhen}. Whoever needs the other behaviour
 * needs a read capability (T58.3), and conflating the two is how a "hidden"
 * salary field ends up readable in the API.
 */
export interface FieldCondition {
  /** The key of the controlling field, in the same record. */
  field: string;
  /** The value it must hold. Compared against the controlling field's COERCED value. */
  equals: FieldConditionValue;
}

/**
 * One field as an author defined it — the instance, not the type.
 *
 * `type` names a registry key. `config` is the type's own configuration, its
 * shape declared by the type. `control` is the author's presentation choice
 * (D5/D6): `RADIO` and `CHECKBOX` were never types, they were a `select` and a
 * `boolean` drawn differently, and the choice belongs to whoever made it.
 */
export interface FieldSpec {
  key: string;
  label: string;
  type: string;
  required?: boolean;
  config?: Record<string, unknown> | null;
  control?: string | null;
  /**
   * Overrides of the type's declared defaults, per DEFINITION.
   *
   * `docs/field-registry.md` D1 and D4: the same concept is read strictly in
   * spec sheets and coercively everywhere else, and "not provided" writes
   * `null` in three systems and omits the key in a fourth. Both decide what an
   * existing caller may send or what is already stored, so both are preserved —
   * and preserved HERE, on the definition, because the alternative is a branch
   * on the surface inside the engine, which is the thing this milestone removes.
   *
   * The migration sets these to match the surface each definition came from.
   */
  strictness?: Strictness;
  onEmpty?: EmptyPolicy;
  /**
   * Shown, and therefore writable, only while its controlling field agrees
   * (M58 T58.2, #188).
   *
   * Evaluated by the ENGINE, once per record, because the engine is the only
   * thing that holds every sibling value — and a type's `validate` must never
   * hold them (exit criterion 3). A hidden field's `required` does not apply,
   * which is the single most common bug in every implementation of this
   * feature, and a submitted value for one is REFUSED rather than stored.
   *
   * 🔒 Presentation, not permission — see {@link FieldCondition}.
   */
  visibleWhen?: FieldCondition | null;
  /**
   * The permission required to READ this field's value (M58 T58.3, #192).
   *
   * Absent means the resource's own permission is the whole answer, which is
   * what every field means today. Present means the field is ABSENT from the
   * response for an actor who lacks it — absent identically to a field that
   * does not exist, so its presence cannot be inferred.
   *
   * 🔒 This, and not {@link visibleWhen}, is how a value is withheld. A
   * condition decides WHEN a field applies and is presentation; this decides
   * WHO may see it and is access control. Conflating them is how a "hidden"
   * salary field ends up readable in the API.
   */
  readPermission?: string | null;
  /**
   * This field's value is DERIVED from its siblings (M58 T58.5, #191).
   *
   * Evaluated by the ENGINE, after input validation and after visibility, for
   * the reason a condition is: only the engine holds every sibling value, and a
   * type's `validate` must never hold them (exit criterion 3).
   *
   * 🔒 A submitted value is REFUSED, never trusted. A computed total the client
   * may set is not a computed total; it is a total with an extra field on the
   * form that happens to be ignored most of the time.
   */
  computed?: FieldComputation | null;
  /**
   * The permission required to WRITE it. Absent means the resource's own.
   *
   * An actor who cannot READ a field cannot write it either — there is no
   * coherent way to ask somebody to preserve what they were never shown — so
   * the read permission is the floor and this narrows further.
   */
  writePermission?: string | null;
}

/**
 * Validating one field nested inside another, supplied by the engine.
 *
 * A structured type needs to validate its own sub-fields, and importing the
 * engine to do it would be a cycle: engine → registry → types → engine. Handing
 * the function in keeps the types leaves of the graph.
 */
export type ChildValidator = (
  spec: FieldSpec,
  raw: unknown,
  context: FieldContext,
) => { ok: true; value: unknown } | { ok: true; omit: true } | FieldRejection;

/** What the engine needs beyond the value itself. */
export interface FieldContext {
  resolution: FieldResolution;
  /** Nesting depth, for the structured types that may contain others. */
  depth?: number;
  /**
   * The strictness in force, resolved by the engine from the definition and the
   * type's default. A type reads this rather than deciding for itself — that is
   * what makes D1 a declared property instead of a hidden branch.
   */
  strictness?: Strictness;
  /** Validate a nested field. Supplied by the engine; see {@link ChildValidator}. */
  validateChild?: ChildValidator;
}

/**
 * A registered field type.
 *
 * `validate` is pure: no I/O, no surface, no branch on where it is being used.
 * Everything it could need is either on the `spec` it is given or in the
 * pre-resolved `context`.
 */
export interface FieldTypeDefinition {
  /** Stable key, lower snake_case: `text`, `multiselect`, `richtext`. */
  key: string;
  /** Developer-facing name. The person-facing one is a message key (T35.3c). */
  label: string;
  kind: FieldKind;
  strictness: Strictness;
  onEmpty: EmptyPolicy;
  /**
   * A JSON Schema fragment describing the STORED value.
   *
   * Required, and not decoration: it is what the metadata contract (T35.3a)
   * serves and what a generated client would compile. A type without one could
   * be validated but not described.
   */
  valueSchema: Record<string, unknown>;
  /** A JSON Schema fragment describing this type's `config`. */
  configSchema?: Record<string, unknown>;
  /** Presentation choices an author may store for this type. */
  controls?: readonly string[];
  /** What must be resolved from the database first. */
  needs?: readonly FieldResolver[];
  /** What a duplicate does with a value of this type (M45 T45.1b). Required. */
  copyBehaviour: FieldCopyBehaviour;
  /** Whether a value of this type may be translated, and how (M45 T45.2b). Required. */
  translatability: FieldTranslatability;
  /** Capability flags the metadata contract may report for a field of this type. */
  capabilities?: FieldCapabilities;
  /**
   * This type is retired: existing definitions keep working, new ones are
   * refused (M58 T58.1, #194).
   *
   * Absent means usable, which is the only safe default — a type that had to
   * opt IN to being usable would retire the whole registry the day somebody
   * added the field and forgot a line.
   */
  deprecated?: FieldDeprecation;
  /**
   * Where a type from outside the kernel is offered (M72 T72.3), beside the
   * kernel's own placement in `SURFACE_TYPES`. Only `OPEN_FIELD_SURFACES` may
   * be named. A module's type is offered while the module runs; a field stored
   * with it while the module is off is kept, read as unavailable, and refused
   * a write.
   */
  surfaces?: readonly FieldSurface[];
  /** The whole of the type's behaviour. Pure. */
  validate: (spec: FieldSpec, raw: unknown, context: FieldContext) => FieldValueResult;
}

/**
 * A type that is on its way out (M58 T58.1, #194).
 *
 * ## Why it is a shape and not a boolean
 *
 * A deprecation is an instruction to somebody, and a bare flag is not one. An
 * author who picks a greyed-out option and is told only "deprecated" has learnt
 * that they cannot do the thing, not what to do instead — so `reason` is
 * required and the refusal quotes it. M35's own four-enum retirement is the
 * case this is built from: the enums had to go, every instance had definitions
 * naming them, and there was no way to say "stop choosing this" that did not
 * also mean "the existing ones stop working".
 *
 * ## The soft half is the whole point
 *
 * Deprecation is enforced at DEFINITION WRITE time and nowhere else. Reads,
 * validation and rendering are untouched, which is what makes it a retirement
 * rather than an outage: an instance with a thousand rows of the retired type
 * keeps serving all of them.
 */
export interface FieldDeprecation {
  /**
   * Why, in a sentence an author can act on. Required.
   *
   * A deprecation with no reason is a flag nobody can respond to — the author
   * cannot tell a type that is being replaced from one that turned out to be
   * unsafe, and those call for different reactions.
   */
  reason: string;
  /**
   * The registry key that supersedes it, when one does.
   *
   * Optional, deliberately (AC 4): sometimes there is no successor, and naming
   * a near-miss to fill the field is worse than saying so — it sends an author
   * to a type that does not do what they need. When it is absent the `reason`
   * is expected to say what to do instead.
   */
  replacedBy?: string;
}

/**
 * What a field of this type can do, as far as the TYPE is concerned.
 *
 * A ceiling, not a promise: a `text` field CAN be sorted on, but whether a
 * particular resource actually offers that is decided by its list contract
 * (#544), which T35.3b reads rather than restates. A type that says `false`
 * here settles the question; a type that says `true` defers it.
 */
export interface FieldCapabilities {
  sortable?: boolean;
  filterable?: boolean;
  searchable?: boolean;
  /** Whether a value may differ per locale (M28). */
  localisable?: boolean;
}
