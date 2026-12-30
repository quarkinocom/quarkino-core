/**
 * The name a response shape has in the OpenAPI document (#20, 1465 A5).
 *
 * A generated client names what the document names: a shape written into twelve
 * operations is twelve types, and a named one is `components.schemas.Broadcast`
 * and one type. So the schema of a resource is given its name where it is
 * defined, and `swagger.plugin.ts` writes the shape once and points at it.
 *
 * - **The object is named, not its content.** The name is kept beside the
 *   object, by identity. Another schema that is equal today keeps no name, and
 *   a spread of a named one (`{ ...addressSchema, … }`) is another shape and has
 *   none either.
 * - **Nothing but the document sees it.** The schema is returned as it was, so
 *   the validator and the serializer compile what they always did. A shape a
 *   route must name in its own schema, because it refers to itself, is a shared
 *   schema instead (`shared.schemas.ts`).
 * - **A name is a promise from 1.0.0**: a client's code imports it. Take it from
 *   the domain, in PascalCase, and prefix the operator's view of a thing a
 *   customer also sees with `Admin`.
 *
 * The same arrangement as `fastify-type-provider-zod`'s, where a schema
 * registered under an `id` becomes a component in `transformObject`
 * (https://github.com/turkerdev/fastify-type-provider-zod).
 */
const names = new WeakMap<object, string>();

const PASCAL_CASE = /^[A-Z][A-Za-z0-9]*$/;

/** Name `schema` in the document, and return the same object. */
export function namedSchema<const S extends object>(name: string, schema: S): S {
  if (!PASCAL_CASE.test(name)) {
    throw new Error(`"${name}" is not a schema name: PascalCase letters and digits.`);
  }
  const held = names.get(schema);
  if (held !== undefined && held !== name) {
    throw new Error(`One schema has one name: "${held}" cannot be "${name}" as well.`);
  }
  names.set(schema, name);
  return schema;
}

/** The name `schema` was given, if any. */
export const schemaNameOf = (schema: object): string | undefined => names.get(schema);
