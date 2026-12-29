/**
 * A content type's stored config, as content reads it (M76 T76.2). Part of
 * content's public entry: a module that keeps its own settings on a type, as
 * commerce keeps a shop type's sale rules, reads them through content's
 * tolerant reader rather than parsing content's column itself.
 */
export {
  ratingsArePublic,
  readContentTypeConfig,
  type ContentTypeConfig,
  type SaleTypeConfig,
} from "../../../models/content/content-relations.config.js";
