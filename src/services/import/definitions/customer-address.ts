import { Ajv, type ValidateFunction } from "ajv";
import {
  createAddressBodySchema,
  updateAddressBodySchema,
} from "../../../models/account/address.schemas.js";
import type { AddressBody } from "../../../models/account/address.types.js";
import {
  createAddressIn,
  findDefaultAddressIn,
  isUntouchedImport,
  updateAddressIn,
  type AddressCreateData,
  type AddressUpdateData,
} from "../../../repositories/account/address.repository.js";
import { AppError, ValidationError } from "../../../utils/app-error.js";
import { addressEditData, newAddressData } from "../../account/address.service.js";
import { CUSTOMER_ADDRESS_COLUMNS } from "../../export/definitions/customer-address.columns.js";
import type { ImportCellError, ImportRunContext, ImportValue } from "../types.js";

/**
 * The default address a customers file carries (#66).
 *
 * Optional as a group: a row with every cell blank says nothing about it. A row
 * with any of it is judged as the address book judges it, by the book's own
 * schemas and rules, whole for a new address and as an edit for one that is
 * there, where a blank cell leaves the stored value alone (D57.13).
 *
 * 🔒 An address is written over only while an import made it and nobody else has
 * touched it since. A person's own is kept, and the row says so.
 */
type Outcome =
  | { kind: "none" }
  | { kind: "kept" }
  | { kind: "refused"; errors: ImportCellError[] }
  | { kind: "create"; data: AddressCreateData }
  | { kind: "update"; id: string; data: AddressUpdateData };

/** What a row whose address was not written says, whatever else it changed. */
export const ADDRESS_KEPT = {
  key: "transfer.import.customer.address_kept",
  column: "addressLine1",
} as const;

const ajv = new Ajv({ allErrors: true, strict: false });
const checkNew = ajv.compile(createAddressBodySchema);
const checkEdit = ajv.compile(updateAddressBodySchema);

type Field = (typeof CUSTOMER_ADDRESS_COLUMNS)[number]["source"]["column"];
const COLUMN_OF = new Map<string, string>(
  CUSTOMER_ADDRESS_COLUMNS.map((column) => [column.source.column, column.key]),
);

/** The cells that say something, as the address book names them. */
function cellsOf(values: Record<string, ImportValue>): Partial<Record<Field, string | number>> {
  const out: Partial<Record<Field, string | number>> = {};
  for (const { key, source } of CUSTOMER_ADDRESS_COLUMNS) {
    const value = values[key];
    if (typeof value === "number") out[source.column] = value;
    else if (typeof value === "string" && value.trim() !== "") out[source.column] = value.trim();
  }
  if (typeof out.countryCode === "string") out.countryCode = out.countryCode.toUpperCase();
  return out;
}

/** The schema's refusals, one per field. The branches of its `anyOf` say only that the city is owed. */
function schemaErrors(check: ValidateFunction, body: object): Map<string, string> {
  const errors = new Map<string, string>();
  if (check(body)) return errors;
  for (const error of check.errors ?? []) {
    if (error.keyword === "anyOf") continue;
    const missing = (error.params as { missingProperty?: string }).missingProperty;
    if (missing === "divisionId") continue;
    const field = missing ?? error.instancePath.slice(1);
    if (!errors.has(field)) {
      errors.set(field, missing ? "validation.required" : "validation.invalid");
    }
  }
  return errors;
}

/** What this row does to the default address of the account it names, if it names one. */
export async function addressOutcome(
  values: Record<string, ImportValue>,
  userId: string | null,
  context: ImportRunContext,
  /** A number in the storage form, or null: the importer's own reading of a phone. */
  storagePhone: (raw: string) => Promise<string | null>,
): Promise<Outcome> {
  const cells = cellsOf(values);
  if (Object.keys(cells).length === 0) return { kind: "none" };

  const refused = (fields: Iterable<[string, string]>): Outcome => ({
    kind: "refused",
    errors: [...fields].map(([field, key]) => ({
      column: COLUMN_OF.get(field) ?? "addressLine1",
      key,
      value: String(cells[field as Field] ?? ""),
    })),
  });

  const stored = userId ? await findDefaultAddressIn(context.tx, userId) : null;
  // What the book already says is not judged again: an unmodified export must
  // import as no change, whatever the rules have become since (T57.1 AC1).
  const differs = (field: Field) => cells[field] !== stored?.[field];
  const badPhones = new Map<string, string>();
  for (const field of ["phone", "secondPhone"] as const) {
    if (typeof cells[field] !== "string" || !differs(field)) continue;
    const number = await storagePhone(cells[field]);
    if (number) cells[field] = number;
    else badPhones.set(field, "transfer.import.customer.invalid_phone");
  }
  if (stored) {
    if (!(Object.keys(cells) as Field[]).some(differs)) return { kind: "none" };
    if (!(await isUntouchedImport(context.tx, stored.id))) return { kind: "kept" };
  }
  if (badPhones.size > 0) return refused(badPhones);

  const body = cells as AddressBody;
  const invalid = schemaErrors(stored ? checkEdit : checkNew, body);
  if (invalid.size > 0) return refused(invalid);
  try {
    return stored
      ? { kind: "update", id: stored.id, data: await addressEditData(stored, body) }
      : { kind: "create", data: await newAddressData(null, body) };
  } catch (error) {
    if (error instanceof ValidationError) return refused(Object.entries(error.fields));
    if (error instanceof AppError && error.messageKey === "account.country_unknown") {
      return refused([["countryCode", error.messageKey]]);
    }
    throw error;
  }
}

/** Write what {@link addressOutcome} decided. True when something was written. */
export async function writeAddress(
  outcome: Outcome,
  userId: string,
  context: ImportRunContext,
): Promise<boolean> {
  if (outcome.kind === "create") {
    await createAddressIn(context.tx, userId, outcome.data, true);
    return true;
  }
  if (outcome.kind === "update") {
    await updateAddressIn(context.tx, outcome.id, userId, outcome.data);
    return true;
  }
  return false;
}
