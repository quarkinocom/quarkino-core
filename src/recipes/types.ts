/**
 * A recipe, as `envelope.schema.json` describes it (M71 T71.7, D71.3; M76
 * D76.9). A kind's data type is its unit's, beside the kind.
 *
 * A step's `data` is its kind's: each kind lists its fields with `fieldsOf`,
 * which holds the list to the data's type, and `defineStepKind` holds the
 * list to the kind's schema, both ways.
 */

/** A value that is wholly an input: `{{inputs.vatRate}}`. It takes the input's type. */
export type Placeholder = `{{inputs.${string}}}`;

export type RecipeInput =
  | { type: "string"; description: string; default: string; maxLength?: number }
  | { type: "enum"; description: string; values: string[]; default: string }
  | { type: "integer"; description: string; default: number; minimum?: number; maximum?: number }
  | { type: "boolean"; description: string; default: boolean }
  | { type: "currency"; description: string; default: string }
  | { type: "locale"; description: string; default: string }
  | { type: "country"; description: string; default: string };

export type InputType = RecipeInput["type"];

/** An image setting or field: a placeholder asset, by its key. */
export interface AssetReference {
  asset: string;
}

export interface RecipeStep {
  key: string;
  /** A kind the kernel or a module contributes (D76.9). */
  kind: string;
  description?: string;
  /** `<recipe>#<step key>`. */
  overrides?: string;
  onConflict?: "stop" | "skip";
  optional?: boolean;
  /** Apply only when this input has this value (T71.9). */
  when?: { input: string; equals: string | number | boolean };
  /** The kind's data, which its schema describes. */
  data: unknown;
}

export interface Recipe {
  $schema?: string;
  schemaVersion: 1;
  id: string;
  version: string;
  title: string;
  description?: string;
  demo?: boolean;
  requires?: { modules?: string[]; recipes?: string[] };
  inputs?: Record<string, RecipeInput>;
  steps: RecipeStep[];
}
