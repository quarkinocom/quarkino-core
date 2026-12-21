import { defaultAscendingListContract, defaultListContract } from "../utils/list-query.js";
import { labelFilterQueryProperty } from "./labels/label.schemas.js";
import { paginationQueryProperties } from "./common.schemas.js";

/**
 * The shared querystring shapes for a list that takes the BASELINE contract
 * (#544 T544.4).
 *
 * A separate module rather than part of `common.schemas.ts` on purpose. Putting
 * it there closed a cycle — `common.schemas` -> `list-query` -> `pagination` ->
 * `common.schemas` — which happens to resolve today only because nothing in it
 * needs a value while the modules are still evaluating. That is a trap for
 * whoever adds one, and forty route files are about to import this.
 */
/**
 * A complete querystring for a list that takes the BASELINE contract and no
 * dimensions of its own (#544 T544.4) — the filtering counterpart of
 * `paginationQuerySchema`, which it replaces wherever a list is adopted.
 *
 * A list with its own dimensions spreads `listQueryProperties` into its own
 * schema instead, exactly as it would `paginationQueryProperties`.
 */
export const listQueryProperties = {
  ...defaultListContract.queryProperties,
  ...paginationQueryProperties,
} as const;

export const listQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: { ...listQueryProperties },
} as const;

/** The baseline properties for a list whose historical order is oldest-first. */
export const ascendingListQueryProperties = {
  ...defaultAscendingListContract.queryProperties,
  ...paginationQueryProperties,
} as const;

/** The same, for a list whose historical order is oldest-first. */
export const ascendingListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...defaultAscendingListContract.queryProperties,
    ...paginationQueryProperties,
  },
} as const;

/** The forms list: the ascending contract, and the label filter beside it (F-230). */
export const formListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...defaultAscendingListContract.queryProperties,
    label: labelFilterQueryProperty,
    ...paginationQueryProperties,
  },
} as const;
