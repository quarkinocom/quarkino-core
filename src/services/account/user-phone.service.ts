import {
  countPhonesForUser,
  createPhone,
  deletePhone,
  findPhoneByNumber,
  findPhoneForUser,
  findPhonesForUserPage,
  promoteOldestPhoneToPrimary,
  setPrimaryPhone,
  updatePhone,
} from "../../repositories/account/user-phone.repository.js";
import { BadRequestError, NotFoundError } from "../../utils/app-error.js";
import { completePhoneNumber } from "../../utils/phone.js";
import type { UserPhoneBody, UserPhoneDTO } from "../../models/account/user-phone.types.js";
import { pageMeta } from "../../utils/pagination.js";
import { userPhoneListContract } from "../../models/account/user-phone.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { listDateContext } from "../settings/report-settings.js";
import { otpPolicy } from "../settings/auth-settings.js";
import { isUniqueViolation } from "../../database/unique-violation.js";

/**
 * A person's contact numbers (M54 T54.1, D54.4).
 *
 * The whole point of this service is what it does NOT touch. `User.phone` is
 * the OTP login identifier — `@unique`, governed by `phoneVerifiedAt` — and
 * nothing here reads or writes it. A number stored through this service is
 * contact data: it may repeat across accounts, it need not be verified, and
 * deleting it must never reach anything else the person owns.
 */

type PhoneRecord = NonNullable<Awaited<ReturnType<typeof findPhoneForUser>>>;

function toPhoneDTO(row: PhoneRecord): UserPhoneDTO {
  return {
    id: row.id,
    number: row.number,
    label: row.label,
    isPrimary: row.isPrimary,
    // Always null in M54 and deliberately still exposed — see the model's doc
    // comment. A field a person can see is a field they can ask about.
    verifiedAt: row.verifiedAt ? row.verifiedAt.toISOString() : null,
  };
}

/**
 * Normalise a submitted number, or refuse it by NAMING the format.
 *
 * The refusal is specific because the mistake is specific: somebody typed their
 * number the way their own phone shows it, without a country code, and the one
 * thing they need to be told is to add one.
 */
async function normaliseOrRefuse(raw: string): Promise<string> {
  // Completed the way the sign-in door completes it (F-270): a national number
  // is good here exactly where it is good there, with the instance's own
  // `auth_default_calling_code`, and with none it is still refused.
  const number = completePhoneNumber(raw, (await otpPolicy()).defaultCallingCode);
  if (!number) {
    throw new BadRequestError({ messageKey: "contact.phone_malformed" });
  }
  return number;
}

/** One page of this person's numbers. An empty page, never a 404 (AC 5). */
export async function listPhones(userId: string, query: ListQueryInput = {}) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = userPhoneListContract.resolve(query, dateContext);
  const { rows, total } = await findPhonesForUserPage(userId, {
    filter: where,
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  return { phones: rows.map(toPhoneDTO), ...pageMeta(total, page) };
}

export async function addPhone(userId: string, body: UserPhoneBody): Promise<UserPhoneDTO> {
  const number = await normaliseOrRefuse(body.number as string);

  // Asked rather than caught. The `@@unique([userId, number])` violation would
  // surface as a 500 with a constraint name in it, and this person's actual
  // problem — they already have this number — has a sentence that says so.
  if (await findPhoneByNumber(userId, number)) {
    throw new BadRequestError({ messageKey: "contact.phone_duplicate" });
  }

  // The first number is always primary; after that, honour the flag. The
  // address book's rule, for the same reason: something has to be the default
  // and a list of one has only one candidate.
  const makePrimary = body.isPrimary === true || (await countPhonesForUser(userId)) === 0;

  try {
    return toPhoneDTO(await createPhone(userId, { number, label: body.label }, makePrimary));
  } catch (error) {
    // Two adds of one number at the same moment both pass the question above;
    // the second reaches the unique index and is answered as the duplicate it
    // is, not as a server error (F-269).
    if (isUniqueViolation(error)) {
      throw new BadRequestError({ messageKey: "contact.phone_duplicate" });
    }
    throw error;
  }
}

export async function editPhone(
  userId: string,
  id: string,
  body: UserPhoneBody,
): Promise<UserPhoneDTO> {
  const existing = await findPhoneForUser(id, userId);
  if (!existing) {
    throw new NotFoundError({ messageKey: "contact.phone_not_found" });
  }

  const number = body.number !== undefined ? await normaliseOrRefuse(body.number) : undefined;
  if (number !== undefined && number !== existing.number) {
    const clash = await findPhoneByNumber(userId, number);
    if (clash) {
      throw new BadRequestError({ messageKey: "contact.phone_duplicate" });
    }
  }

  let updated;
  try {
    updated = await updatePhone(id, {
      ...(number !== undefined ? { number } : {}),
      ...(body.label !== undefined ? { label: body.label } : {}),
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new BadRequestError({ messageKey: "contact.phone_duplicate" });
    }
    throw error;
  }

  // A separate statement rather than a field on the update, because making one
  // number primary is a statement about ALL of this person's rows — see the
  // repository.
  if (body.isPrimary === true && !existing.isPrimary) {
    await setPrimaryPhone(id, userId);
    return toPhoneDTO({ ...updated, isPrimary: true });
  }
  return toPhoneDTO(updated);
}

export async function makePhonePrimary(userId: string, id: string): Promise<UserPhoneDTO> {
  const existing = await findPhoneForUser(id, userId);
  if (!existing) {
    throw new NotFoundError({ messageKey: "contact.phone_not_found" });
  }
  await setPrimaryPhone(id, userId);
  return toPhoneDTO({ ...existing, isPrimary: true });
}

export async function removePhone(userId: string, id: string): Promise<void> {
  const existing = await findPhoneForUser(id, userId);
  if (!existing) {
    throw new NotFoundError({ messageKey: "contact.phone_not_found" });
  }
  // Any address pointing at it keeps its `SetNull` reference — the delete
  // reaches the number and nothing else (AC 7).
  // Two deletes at once both found the row above; the second deletes nothing
  // and is answered as the missing number it now is (F-269).
  if ((await deletePhone(id)) === 0) {
    throw new NotFoundError({ messageKey: "contact.phone_not_found" });
  }
  if (existing.isPrimary) {
    await promoteOldestPhoneToPrimary(userId);
  }
}

/**
 * Refuse an address that points at a number this person does not hold (AC 6).
 *
 * A foreign key cannot express "and it must be YOURS" — it only knows the row
 * exists. Without this check an address would be a way to name a stranger's
 * row, and the id is a cuid somebody would have to guess; that is a weaker
 * defence than a check, not a substitute for one.
 *
 * `null` clears the reference and is always allowed: choosing to stop naming a
 * number needs no permission.
 */
export async function assertPhoneBelongsToUser(
  userId: string,
  userPhoneId: string | null | undefined,
): Promise<void> {
  if (userPhoneId === undefined || userPhoneId === null) return;
  if (!(await findPhoneForUser(userPhoneId, userId))) {
    throw new BadRequestError({ messageKey: "contact.phone_not_yours" });
  }
}
