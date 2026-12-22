import { findContentTypeByKey } from "../../repositories/content/content-type.repository.js";
import { findTaxonomyByKey } from "../../repositories/taxonomy/taxonomy.repository.js";
import { ValidationError } from "../../utils/app-error.js";

/**
 * A REFERENCE or a TAXONOMY field must name something that exists (F-341).
 *
 * `validateFieldConfig` is pure and checks the SHAPE: a key is present and is a
 * string. Whether the type or the taxonomy is there is a question for the
 * database, so it is asked here, at the moment the definition is written. A
 * mistyped key used to be stored and found later by the author, as an empty
 * picker, with nothing to say who typed it.
 *
 * Walks a group's members and a repeatable's item fields too: the same key is as
 * wrong inside one as outside.
 */
export async function assertFieldTargetsExist(config: unknown, path = "config"): Promise<void> {
  if (!config || typeof config !== "object" || Array.isArray(config)) return;
  const node = config as Record<string, unknown>;

  if (typeof node.refContentTypeKey === "string") {
    if (!(await findContentTypeByKey(node.refContentTypeKey))) {
      refuseUnknown(`${path}.refContentTypeKey`, node.refContentTypeKey);
    }
  }
  if (typeof node.taxonomyKey === "string") {
    if (!(await findTaxonomyByKey(node.taxonomyKey))) {
      refuseUnknown(`${path}.taxonomyKey`, node.taxonomyKey);
    }
  }
  for (const listKey of ["subFields", "itemFields"] as const) {
    const members = node[listKey];
    if (!Array.isArray(members)) continue;
    for (const [index, member] of members.entries()) {
      if (member && typeof member === "object") {
        await assertFieldTargetsExist(
          (member as { config?: unknown }).config,
          `${path}.${listKey}[${index}].config`,
        );
      }
    }
  }
}

function refuseUnknown(path: string, key: string): never {
  throw new ValidationError(
    { [path]: "content.field_reference_unknown" },
    { messageKey: "content.field_reference_unknown", params: { key } },
  );
}
