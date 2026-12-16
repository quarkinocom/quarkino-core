/**
 * English catalog — a person's contact numbers (M54 T54.1).
 *
 * One domain file for the milestone's PERSON half, beside `geo.ts` for its
 * place half, rather than keys added to the shared `account.ts`: two sessions
 * each adding a whole file cannot conflict, and two editing one shared file
 * always can.
 *
 * ## Why these are not in `account.ts` even though they are account messages
 *
 * `account.phone_in_use` already exists there and means something this file
 * must never be confused with — it is about `User.phone`, the OTP login
 * identifier, which is `@unique` across the instance. A contact number is not
 * unique across the instance and can never produce that refusal. Two adjacent
 * keys, one saying "somebody else has this number" and one saying "you already
 * have this number", is how a caller ends up reading the wrong one.
 */
export const enContact: Readonly<Record<string, string>> = {
  // The format refusal NAMES the format. "Invalid phone number" tells somebody
  // who typed their number the way their own phone displays it nothing about
  // what to do next, and the thing they must do is add a country code.
  "contact.phone_malformed":
    "Enter the number in international format, starting with the country code — for example +393401234567.",
  // Per PERSON, and the wording says so. A message reading "that number is
  // already in use" would describe the instance-wide rule this model exists to
  // not have.
  "contact.phone_duplicate": "That number is already on your list.",
  "contact.phone_not_found": "No such number on your list.",
  "contact.phone_not_yours":
    "That number is not on your list, so it cannot be used for this address.",
};
