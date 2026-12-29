import type { Address } from "../../generated/prisma/client.js";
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
import { checkedAddressExtras } from "./address-extras.js";
import { countryExists } from "../../repositories/reference/reference.repository.js";
import { assertPhoneBelongsToUser } from "./user-phone.service.js";
import {
  assertPlaceNamed,
  checkAddressDivision,
  type AddressPlace,
} from "../geo/address-division.js";
import { BadRequestError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import { toAddressDTO } from "../../models/account/address.mappers.js";
import type { AddressBody, AddressDTO } from "../../models/account/address.types.js";
import { pageMeta } from "../../utils/pagination.js";
import { addressListContract } from "../../models/account/address.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { listDateContext } from "../settings/report-settings.js";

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

/**
 * What a new address is stored as, or the refusal: every rule of the book but
 * the write, so an import judges a row as `POST /me/addresses` judges a body.
 */
export async function newAddressData(
  userId: string | null,
  input: AddressBody,
): Promise<AddressCreateData> {
  const body = await checkedAddressExtras(input);
  await assertCountry(body.countryCode);
  // AC 6: an address may name one of THIS person's contact numbers and nobody
  // else's. The foreign key only knows the row exists.
  if (userId) await assertPhoneBelongsToUser(userId, body.userPhoneId);
  // The place, if named: it exists, is offered, is in the country and is as
  // precise as the shop asks (`address-division.ts`). No organisation check is
  // needed: `Division` is instance-scoped reference data (T54.2 AC 7), so there
  // is no other organisation's tree to reach into.
  if (!body.divisionId) await assertPlaceNamed(body.countryCode as string);
  const place: AddressPlace | null = body.divisionId
    ? await checkAddressDivision({
        divisionId: body.divisionId,
        countryCode: body.countryCode as string,
      })
    : null;
  // The text an address names its place by, read from the place when the body
  // leaves it out. The customer's own words win whenever they are given.
  const city = body.city ?? place?.city ?? null;
  if (!city) {
    throw new ValidationError(
      { city: "validation.required" },
      { messageKey: "validation.required" },
    );
  }
  const province = body.province ?? place?.province ?? undefined;
  return {
    label: body.label,
    firstName: body.firstName,
    lastName: body.lastName,
    company: body.company,
    address1: body.address1 as string,
    address2: body.address2,
    city,
    province,
    zip: body.zip as string,
    countryCode: body.countryCode as string,
    phone: body.phone,
    secondPhone: body.secondPhone,
    latitude: body.latitude,
    longitude: body.longitude,
    userPhoneId: body.userPhoneId ?? null,
    divisionId: body.divisionId ?? null,
  };
}

export async function addAddress(userId: string, body: AddressBody): Promise<AddressDTO> {
  const data = await newAddressData(userId, body);
  // The first address is always the default; otherwise honor the flag.
  const existingCount = await countAddressesForUser(userId);
  const makeDefault = body.isDefault === true || existingCount === 0;
  const created = await createAddress(userId, data, makeDefault);
  return toAddressDTO(created);
}

/** The columns that say where an address is, rather than whom it is for. */
const WHERE_IT_IS = ["address1", "city", "province", "zip", "countryCode", "divisionId"] as const;

/** What an edit of this address stores, or the refusal: `PATCH /me/addresses/{id}`'s rules. */
export async function addressEditData(
  existing: Address,
  input: AddressBody,
): Promise<AddressUpdateData> {
  const userId = existing.userId;
  const body = await checkedAddressExtras(input);
  await assertCountry(body.countryCode);
  await assertPhoneBelongsToUser(userId, body.userPhoneId);
  // A new place is checked in full. The place the address already names is
  // kept even if it was retired since, but it must still be in the country the
  // address now says.
  const countryCode = body.countryCode ?? existing.countryCode;
  const divisionId = body.divisionId !== undefined ? body.divisionId : existing.divisionId;
  if (divisionId && (body.divisionId !== undefined || body.countryCode !== undefined)) {
    await checkAddressDivision({ divisionId, countryCode, current: existing.divisionId });
  }
  // An edit that moves the address without a place, when the shop asks for one.
  // An edit of anything else (a label, a phone) leaves an older text-only
  // address as it was: the rule is about where an address is, not who it is for.
  const moves =
    body.divisionId !== undefined ||
    body.countryCode !== undefined ||
    body.city !== undefined ||
    body.province !== undefined;
  if (!divisionId && moves) await assertPlaceNamed(countryCode);

  // A pin is where the address WAS. An edit that moves the address and says
  // nothing of the pin, as a form that does not know pins sends it, drops it:
  // a courier follows the pin, and none is safer than the old door's.
  const moved = WHERE_IT_IS.some((key) => body[key] !== undefined && body[key] !== existing[key]);
  const pin =
    body.latitude !== undefined
      ? { latitude: body.latitude, longitude: body.longitude }
      : moved
        ? { latitude: null, longitude: null }
        : {};

  return {
    ...pin,
    ...(body.secondPhone !== undefined ? { secondPhone: body.secondPhone } : {}),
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
  const data = await addressEditData(existing, body);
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
