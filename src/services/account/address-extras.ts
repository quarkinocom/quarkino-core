import { otpPolicy } from "../settings/auth-settings.js";
import { completePhoneNumber } from "../../utils/phone.js";
import { ValidationError } from "../../utils/app-error.js";

/** The map pin and the second number an address may carry (#66). */
export interface AddressExtras {
  secondPhone?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  /** What an answer added for its reader. Never stored. */
  cityName?: string | null;
  provinceName?: string | null;
}

/**
 * An address with its second number as it is stored, or the refusal that names
 * the field. For every surface that takes an address: the book, checkout and
 * the order desk.
 *
 * The number is completed as every other contact number is, with the shop's
 * calling code, and may be a landline: nothing is sent to it. A pin is a
 * latitude AND a longitude. Half of one is refused, on an edit too, where it
 * would join a new latitude to the old longitude.
 *
 * The names an answer gives beside `city` and `province` are dropped: they are
 * one reader's words for the place, and the place is what is stored.
 */
export async function checkedAddressExtras<T extends AddressExtras>(given: T): Promise<T> {
  const address = { ...given };
  delete address.cityName;
  delete address.provinceName;
  const { latitude, longitude, secondPhone } = address;
  const alike =
    (latitude === undefined && longitude === undefined) ||
    (latitude === null && longitude === null) ||
    (typeof latitude === "number" && typeof longitude === "number");
  if (!alike) {
    const missing = typeof latitude === "number" ? "longitude" : "latitude";
    throw new ValidationError(
      { [missing]: "address.location_incomplete" },
      { messageKey: "address.location_incomplete" },
    );
  }
  if (secondPhone === undefined) return address;
  if (!secondPhone?.trim()) return { ...address, secondPhone: null };
  const number = completePhoneNumber(secondPhone, (await otpPolicy()).defaultCallingCode);
  if (!number) {
    throw new ValidationError(
      { secondPhone: "contact.phone_malformed" },
      { messageKey: "contact.phone_malformed" },
    );
  }
  return { ...address, secondPhone: number };
}
