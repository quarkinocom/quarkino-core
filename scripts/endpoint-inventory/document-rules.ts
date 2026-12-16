import { validate } from "@readme/openapi-parser";

/**
 * The rules an API document this repository commits is held to (#1131), in
 * one place: the core's (`docs/endpoints/openapi.json`, held by
 * `test/endpoint/_meta/openapi-document-valid.test.ts`) and a project's
 * (`docs/projects/openapi.json`, held by `npm run project:openapi -- --check`,
 * M82 T82.3). Two copies of a rule drift; a project would then be held to
 * last year's.
 *
 * - It declares `3.1.0`, the version its schemas are written in.
 * - It validates with zero errors: the version's official schema, and the
 *   rules a schema cannot state (a path parameter missing from its template,
 *   a duplicated parameter or `operationId`), by `@readme/openapi-parser`.
 * - It carries no `nullable`, a 3.0 keyword a 3.1 reader ignores: not an
 *   error to the validator, since 3.1 admits unknown keywords, which is the
 *   danger. A generator types such a field as never null.
 */

export const OPENAPI_VERSION = "3.1.0";

export const NULLABLE_RULE =
  'carries `nullable`, a 3.0 keyword a 3.1 reader ignores: write `type: ["string", "null"]`';

/** The validator's findings, first line of each; empty when the document is valid. */
export async function validatorFindings(document: unknown): Promise<string[]> {
  const result = await validate(document as Parameters<typeof validate>[0]);
  return result.valid ? [] : result.errors.map((error) => error.message.split("\n")[0] ?? "");
}

/** Every node that carries `key`, by JSON path. */
export function nodesWith(value: unknown, key: string, path = "$"): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => nodesWith(item, key, `${path}[${index}]`));
  }
  if (value === null || typeof value !== "object") return [];
  const own = Object.hasOwn(value, key) ? [path] : [];
  return [
    ...own,
    ...Object.entries(value).flatMap(([name, child]) => nodesWith(child, key, `${path}.${name}`)),
  ];
}

/** Every rule `document` breaks, one line each; empty when it keeps them all. */
export async function documentProblems(document: unknown): Promise<string[]> {
  const declared = (document as { openapi?: unknown } | null)?.openapi;
  const version =
    declared === OPENAPI_VERSION
      ? []
      : [`declares openapi ${String(declared)}, not ${OPENAPI_VERSION}`];
  const paths = (document as { paths?: unknown } | null)?.paths;
  const nullable = nodesWith(paths, "nullable").map((at) => `${at} ${NULLABLE_RULE}`);
  const invalid = (await validatorFindings(document)).map((finding) => `invalid: ${finding}`);
  return [...version, ...invalid, ...nullable];
}
