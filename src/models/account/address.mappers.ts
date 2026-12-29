import type { Address } from "../../generated/prisma/client.js";
import type { AddressDTO } from "./address.types.js";

/** Maps an Address row to its public DTO (no user id / timestamps leak). */
export function toAddressDTO(a: Address): AddressDTO {
  return {
    id: a.id,
    label: a.label,
    firstName: a.firstName,
    lastName: a.lastName,
    company: a.company,
    address1: a.address1,
    address2: a.address2,
    city: a.city,
    province: a.province,
    zip: a.zip,
    countryCode: a.countryCode,
    phone: a.phone,
    secondPhone: a.secondPhone,
    latitude: a.latitude,
    longitude: a.longitude,
    userPhoneId: a.userPhoneId,
    divisionId: a.divisionId,
    isDefault: a.isDefault,
  };
}
