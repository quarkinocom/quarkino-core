/**
 * A content type and its fields, as a module that keeps its own rows on a
 * type's entries reads them (M79). Part of content's public entry: commerce
 * reads which fields of a product type are options through these, rather than
 * through content's repository and mappers.
 */
export {
  findContentTypeById,
  findContentTypeByKey,
  type ContentTypeWithFields,
} from "../../../repositories/content/content-type.repository.js";
/** The fields a type's list card carries, as the catalogue's product card reads them. */
export { findCardFields, type CardField } from "../../../services/content/card-fields.js";
export { resolveFields } from "../../../services/content/entry-mappers.js";
export type { ResolvedContentField } from "../../../models/content/field.types.js";
