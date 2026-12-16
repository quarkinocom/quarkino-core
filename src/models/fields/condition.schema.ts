/**
 * A field's visibility condition, in the contract (M58 T58.2, #188).
 *
 * One fragment, shared by the two surfaces that store one and by the metadata
 * document that reports it. Written once because the shape is the whole point:
 * the task's DoD says the condition stays `{ field, equals }` unless a stated
 * requirement forces more, and three copies of the schema is how a fourth key
 * arrives on one surface and not the others.
 *
 * `equals` is the sale-rules value vocabulary — string, number, boolean, a list
 * of strings for a multiselect, or null for "not answered". `additionalProperties:
 * false` is what keeps an operator out of the expression language.
 *
 * Every leaf carries a bound (#532's input-bounds ratchet). They are not
 * defensive round numbers: `field` is a field KEY, which is why it takes the
 * same 80 the spec-key schema gives one; `equals` compares against a stored
 * ANSWER, so it takes the widest single answer the select vocabulary can hold;
 * and the numeric bound is JavaScript's own integer-safety limit, past which a
 * comparison stops meaning what it says.
 */
const CONDITION_KEY_MAX = 80;
const CONDITION_VALUE_MAX = 500;
const CONDITION_NUMBER_MAX = Number.MAX_SAFE_INTEGER;
export const fieldConditionSchema = {
  type: ["object", "null"],
  additionalProperties: false,
  required: ["field", "equals"],
  properties: {
    field: { type: "string", minLength: 1, maxLength: CONDITION_KEY_MAX },
    equals: {
      anyOf: [
        { type: "string", maxLength: CONDITION_VALUE_MAX },
        { type: "number", maximum: CONDITION_NUMBER_MAX },
        { type: "boolean" },
        { type: "null" },
        {
          type: "array",
          maxItems: 64,
          items: { type: "string", maxLength: CONDITION_VALUE_MAX },
        },
      ],
    },
  },
} as const;

/**
 * A field's DERIVATION, in the contract (M58 T58.5, #191).
 *
 * A closed declarative calculator (D58.1): three operations, arguments that are
 * literals, sibling references or nested computations, bounded depth. The
 * recursion is expressed with `$ref` to the fragment itself so the schema says
 * the same thing the evaluator does — there is no string here that is ever
 * parsed as code, and `additionalProperties: false` is what keeps it that way.
 */
export const fieldComputationSchema = {
  $id: "fieldComputation",
  type: ["object", "null"],
  additionalProperties: false,
  required: ["op", "args"],
  properties: {
    op: { type: "string", enum: ["concat", "sum", "coalesce"] },
    args: {
      type: "array",
      maxItems: 32,
      items: {
        anyOf: [
          { type: "string", maxLength: CONDITION_VALUE_MAX },
          { type: "number", maximum: CONDITION_NUMBER_MAX },
          { type: "boolean" },
          { type: "null" },
          {
            type: "object",
            additionalProperties: false,
            required: ["field"],
            properties: {
              field: { type: "string", minLength: 1, maxLength: CONDITION_KEY_MAX },
            },
          },
          { $ref: "fieldComputation" },
        ],
      },
    },
  },
} as const;

/**
 * The way a route names {@link fieldComputationSchema}: by reference, never
 * inline (#1109).
 *
 * The schema is registered once, as the kernel's shared schema
 * (`src/models/shared.schemas.ts`), for the generator and the validator alike —
 * `fastify.addSchema` is the generator's own path for a shared schema, and the
 * only one that emits it under `components.schemas`. Embedded inline, Ajv still resolved the
 * recursion and validated correctly, but the published document rewrote the
 * self-reference to `#/components/schemas/fieldComputation` and never emitted
 * the component, so every client generator stopped at a reference to nothing.
 */
export const fieldComputationRef = { $ref: "fieldComputation#" } as const;
