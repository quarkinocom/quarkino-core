/**
 * What a module's recipe kind builds on when it writes content (M76 T76.2,
 * D76.9): a product is an entry, and its type's fields are content's.
 *
 * Content's public entry for recipes, as `filter-points.ts` is for its
 * refusal points: a dependant imports these rather than content's services.
 * Its kinds refer to content's shared vocabulary by name in their schemas
 * (`#/$defs/content.entryRef`, `content.termRef`, `content.fieldAttachment`,
 * `content.menuItem`), which the composition checks they may reach.
 */
export {
  attachFields,
  createEntryStep,
  findEntryStep,
  type FieldAttachment,
} from "../../../services/content/recipe-kinds.js";
export { contentTypeIdOf } from "../../../services/content/recipe-refs.js";
