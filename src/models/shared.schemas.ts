import type { Composition } from "../modules/composed.js";
import { actorComponentSchema, errorResponseSchema } from "./common.schemas.js";
import { fieldComputationSchema } from "./fields/condition.schema.js";
import { assetComponentSchema } from "./media/media.schemas.js";
import { roleComponentSchema } from "./admin/role.schemas.js";
import { organizationComponentSchema } from "./admin/organization.schemas.js";
import { settingComponentSchema } from "./settings/setting.schemas.js";
import { currencyComponentSchema } from "./currency/currency.schemas.js";
import { userComponentSchema } from "./user/admin-user.schemas.js";

/**
 * The schemas a route names by `$ref` rather than embeds (#1109): each unit
 * contributes its own to the `sharedSchemas` slot (M76 T76.2), and `buildApp`
 * hands the list to both of its consumers.
 *
 * Two consumers read this ONE list, and they are the reason it is a list:
 *
 * - the swagger plugin registers each with `fastify.addSchema`, which is the
 *   generator's path for emitting a schema under `components.schemas`
 *   (https://github.com/fastify/fastify-swagger, "Managing your $refs");
 * - the validator compiler adds each to its own Ajv instances. It builds them
 *   itself (`validation.plugin.ts`), so it never sees what `addSchema`
 *   registered — which went unnoticed while the only shared schema was
 *   `ErrorResponse`, a RESPONSE schema that Ajv is never asked to compile.
 *
 * A schema that refers to itself belongs here: embedded inline, Ajv resolves
 * the recursion but the generator rewrites the self-reference to a component it
 * never emits. The conformance sweep's dangling-reference rule fails on the
 * next one.
 */
export interface SharedSchema {
  /** The component's name: what a route's `$ref` names (`"Order#"`), and its key in the spec. */
  readonly $id: string;
}

/**
 * The keys of an OpenAPI Components Object "MUST use keys that match the
 * regular expression" below (https://spec.openapis.org/oas/v3.1.0#components-object),
 * and the `$id` is the key: the swagger plugin names a component by it.
 */
const COMPONENT_NAME = /^[a-zA-Z0-9.\-_]+$/;

/** Hold a contributed schema to being one a route can name and the spec can list. */
export function defineSharedSchema<S extends SharedSchema>(schema: S): S {
  if (schema === null || typeof schema !== "object" || Array.isArray(schema)) {
    throw new Error("A shared schema is a JSON schema object.");
  }
  const id: unknown = schema.$id;
  if (typeof id !== "string" || !COMPONENT_NAME.test(id)) {
    throw new Error(
      `The shared schema "${String(id)}" needs an $id of letters, digits, ".", "-" or "_": ` +
        "it is the component's key in the published spec, and a route's `$ref` names it.",
    );
  }
  return schema;
}

/**
 * The kernel's: the error envelope every route answers with, and the shapes
 * a generated client should name rather than inline (#1133), chosen by
 * `scripts/openapi/census.ts`. A module's are its unit's.
 */
export const KERNEL_SHARED_SCHEMAS: readonly SharedSchema[] = [
  errorResponseSchema,
  actorComponentSchema,
  assetComponentSchema,
  fieldComputationSchema,
  // #20: the main object of each of the panel's lists and reads, named once.
  userComponentSchema,
  roleComponentSchema,
  organizationComponentSchema,
  settingComponentSchema,
  currencyComponentSchema,
];

const byKnown = new WeakMap<readonly SharedSchema[], readonly SharedSchema[]>();

/**
 * The shared schemas an app registers: every unit's the composition KNOWS,
 * enabled or not (M76 D76.4), ordered by `$id`.
 *
 * Known, not only composed, because that is what the spec has always been:
 * one list, registered in every app, so an instance with commerce off still
 * lists `Order` among its components, as it did when the kernel imported it.
 * Ordered by `$id` so the list does not follow the order the units compose
 * in: it is the order the committed `docs/endpoints/openapi.json` has always
 * listed them in, since the inventory sorts every key.
 */
export function sharedSchemasOf(composition: Composition): readonly SharedSchema[] {
  const entries = (composition.known ?? composition).slot<SharedSchema>("sharedSchemas").entries;
  let sorted = byKnown.get(entries);
  if (!sorted) {
    sorted = Object.freeze(
      [...entries].sort((a, b) => (a.$id < b.$id ? -1 : a.$id > b.$id ? 1 : 0)),
    );
    byKnown.set(entries, sorted);
  }
  return sorted;
}
