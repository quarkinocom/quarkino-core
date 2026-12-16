import {
  countAddressesForUser,
  createAddress,
  deleteAddress,
  findAddressForUser,
  findAddressesForUserPage,
  promoteLatestAddressToDefault,
  setDefaultAddress,
  updateAddress,
  type AddressCreateData,
  type AddressUpdateData,
} from "../../repositories/account/address.repository.js";
import { countryExists } from "../../repositories/reference/reference.repository.js";
import { assertPhoneBelongsToUser } from "./user-phone.service.js";
import { findDivision } from "../../repositories/geo/division.repository.js";
import { BadRequestError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import { toAddressDTO } from "../../models/account/address.mappers.js";
import type { AddressBody, AddressDTO } from "../../models/account/address.types.js";
import { pageMeta } from "../../utils/pagination.js";
import { addressListContract } from "../../models/account/address.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { listDateContext } from "../settings/report-settings.js";

/**
 * Reject a division id the tree does not have (M54 T54.5).
 *
 * Validated against the TREE rather than trusted, for the same reason the
 * country code is: an address naming a place that does not exist is an address
 * every downstream prefix read will quietly skip. `null` clears the reference
 * and is always allowed — deciding an address is not in a known place needs no
 * permission, and it is the state every existing row is in.
 *
 * No organisation check is needed and that is not an omission: `Division` is
 * instance-scoped reference data (T54.2 AC 7), so there is no other
 * organisation's tree to reach into. T54.5 AC 5 asserts that scope decision is
 * load-bearing rather than incidental.
 */
async function assertDivision(id: string | null | undefined): Promise<void> {
  if (id === undefined || id === null) return;
  if (!(await findDivision(id))) {
    // Named in the address body, so 422 with the field (#932). The sibling
    // `NotFoundError` for this key is `GET/PATCH /admin/divisions/{id}`, where
    // the division is what the path addressed.
    throw new ValidationError({ divisionId: "geo.not_found" }, { messageKey: "geo.not_found" });
  }
}

/** Reject a country code that isn't in the ISO 3166 reference table. */
async function assertCountry(code: string | undefined): Promise<void> {
  if (code === undefined) return;
  if (!(await countryExists(code))) {
    throw new BadRequestError({ messageKey: "account.country_unknown" });
  }
}

export async function listAddresses(userId: string, query: ListQueryInput = {}) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = addressListContract.resolve(query, dateContext);
  const { rows, total } = await findAddressesForUserPage(userId, {
    filter: where,
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  return { addresses: rows.map(toAddressDTO), ...pageMeta(total, page) };
}

export async function addAddress(userId: string, body: AddressBody): Promise<AddressDTO> {
  await assertCountry(body.countryCode);
  // AC 6: an address may name one of THIS person's contact numbers and nobody
  // else's. The foreign key only knows the row exists.
  await assertPhoneBelongsToUser(userId, body.userPhoneId);
  await assertDivision(body.divisionId);
  // The first address is always the default; otherwise honor the flag.
  const existingCount = await countAddressesForUser(userId);
  const makeDefault = body.isDefault === true || existingCount === 0;

  const data: AddressCreateData = {
    label: body.label,
    firstName: body.firstName,
    lastName: body.lastName,
    company: body.company,
    address1: body.address1 as string,
    address2: body.address2,
    city: body.city as string,
    province: body.province,
    zip: body.zip as string,
    countryCode: body.countryCode as string,
    phone: body.phone,
    userPhoneId: body.userPhoneId ?? null,
    divisionId: body.divisionId ?? null,
  };

  const created = await createAddress(userId, data, makeDefault);
  return toAddressDTO(created);
}

export async function editAddress(
  userId: string,
  id: string,
  body: AddressBody,
): Promise<AddressDTO> {
  const existing = await findAddressForUser(id, userId);
  if (!existing) {
    throw new NotFoundError({ messageKey: "address.not_found" });
  }
  await assertCountry(body.countryCode);
  await assertPhoneBelongsToUser(userId, body.userPhoneId);
  await assertDivision(body.divisionId);

  const data: AddressUpdateData = {
    ...(body.label !== undefined ? { label: body.label } : {}),
    ...(body.firstName !== undefined ? { firstName: body.firstName } : {}),
    ...(body.lastName !== undefined ? { lastName: body.lastName } : {}),
    ...(body.company !== undefined ? { company: body.company } : {}),
    ...(body.address1 !== undefined ? { address1: body.address1 } : {}),
    ...(body.address2 !== undefined ? { address2: body.address2 } : {}),
    ...(body.city !== undefined ? { city: body.city } : {}),
    ...(body.province !== undefined ? { province: body.province } : {}),
    ...(body.zip !== undefined ? { zip: body.zip } : {}),
    ...(body.countryCode !== undefined ? { countryCode: body.countryCode } : {}),
    ...(body.phone !== undefined ? { phone: body.phone } : {}),
    ...(body.userPhoneId !== undefined ? { userPhoneId: body.userPhoneId } : {}),
    ...(body.divisionId !== undefined ? { divisionId: body.divisionId } : {}),
  };

  const updated = await updateAddress(id, userId, data, body.isDefault);
  return toAddressDTO(updated);
}

export async function makeAddressDefault(userId: string, id: string): Promise<AddressDTO> {
  const existing = await findAddressForUser(id, userId);
  if (!existing) {
    throw new NotFoundError({ messageKey: "address.not_found" });
  }
  const updated = await setDefaultAddress(id, userId);
  return toAddressDTO(updated);
}

export async function removeAddress(userId: string, id: string): Promise<void> {
  const existing = await findAddressForUser(id, userId);
  if (!existing) {
    throw new NotFoundError({ messageKey: "address.not_found" });
  }
  await deleteAddress(id);
  // If we removed the default, promote another so there's always a default
  // to prefill checkout with (when any address remains).
  if (existing.isDefault) {
    await promoteLatestAddressToDefault(userId);
  }
}
