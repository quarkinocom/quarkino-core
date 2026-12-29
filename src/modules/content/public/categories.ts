/**
 * The categories of a content type, as a module that lists its entries filters
 * and counts by them (#64). Part of content's public entry: the catalogue reads
 * the vocabularies through this, rather than through their repository.
 */
export {
  categoryNames,
  categoryTree,
  termsUnder,
  type CategoryTerm,
  type CategoryTree,
} from "../../../services/taxonomy/category-tree.js";
