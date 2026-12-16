import type { FieldTypeDefinition } from "../types.js";
import { simpleFieldTypes } from "./simple.types.js";
import { choiceFieldTypes } from "./choice.types.js";
import { contactFieldTypes } from "./contact.types.js";
import { mediaFieldTypes } from "./media.types.js";
import { relationFieldTypes } from "./relation.types.js";
import { structuredFieldTypes } from "./structured.types.js";

/**
 * The nineteen (M35 T35.1c).
 *
 * Twenty-one names became nineteen types: `RADIO` is a `select` drawn as
 * buttons and `CHECKBOX` is a `boolean` drawn as a box, and both are controls an
 * author chose rather than types the system has. Grouped by what they are for,
 * and contributed by explicit import — no filesystem scan, so the set is
 * deterministic.
 */
export const ALL_FIELD_TYPES: FieldTypeDefinition[] = [
  ...simpleFieldTypes,
  ...choiceFieldTypes,
  ...contactFieldTypes,
  ...mediaFieldTypes,
  ...relationFieldTypes,
  ...structuredFieldTypes,
];
