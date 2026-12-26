import { logger } from "../../lib/logger.js";
import { notify, type NotifyOptions } from "../notifications/notify.js";
import {
  contactRecipients,
  recordRecipients,
  type RecordContact,
} from "../notifications/record-contact.js";
import { findUserById } from "../../repositories/user/user.repository.js";
import { otpPolicy } from "../settings/auth-settings.js";
import type { GuestContact } from "../commerce/commerce-settings.js";
import { formatAmountForMessage } from "../currency/format-amount.js";
import { completePhoneNumber } from "../../utils/phone.js";
import { BadRequestError, ValidationError } from "../../utils/app-error.js";

/**
 * Whom an order's notices go to (#68): an email, a phone in E.164, or both.
 *
 * Taken once, when the order is placed, and kept on it: a person who changes
 * their address or number later does not move the notices of an order they
 * already placed. At least one is there, which the table holds too
 * (`orders_contact_present`).
 */
export type OrderContact = RecordContact;

/** A typed number as an order keeps it, or the refusal that names its field. */
export async function typedPhone(raw: string | null | undefined): Promise<string | null> {
  if (!raw?.trim()) return null;
  const phone = completePhoneNumber(raw, (await otpPolicy()).defaultCallingCode);
  if (!phone) {
    throw new ValidationError(
      { phone: "contact.phone_malformed" },
      { messageKey: "contact.phone_malformed" },
    );
  }
  return phone;
}

/**
 * A signed-in buyer's contact: the account's email, else its phone.
 *
 * 🔒 The phone only once the account PROVED it (`phoneVerifiedAt`): one an
 * operator typed may be a stranger's, and an order's notices say what somebody
 * bought. An account with no email may still type one, kept on this order and
 * never written to the account (#279); an account that has one keeps it, so a
 * request cannot send another person's receipts somewhere else.
 *
 * Null when there is neither, for the caller to refuse in its own words.
 */
export async function accountContact(
  userId: string,
  typedEmail: string | null,
): Promise<OrderContact | null> {
  const account = await findUserById(userId);
  if (account?.email) return { email: account.email, phone: null };
  const phone = account?.phoneVerifiedAt ? account.phone : null;
  return typedEmail || phone ? { email: typedEmail, phone } : null;
}

/** Who may not check out yet, as the field they have to fill in. */
export async function checkoutContact(input: {
  userId: string | null;
  email: string | null;
  phone: string | null | undefined;
  guestContact: GuestContact;
}): Promise<OrderContact> {
  if (input.userId) {
    const contact = await accountContact(input.userId, input.email);
    if (contact) return contact;
    // A field to fill in, not a malformed request (422, naming the field).
    throw new ValidationError(
      { email: "checkout.account_email_required" },
      { messageKey: "checkout.account_email_required" },
    );
  }
  // A phone is read only where the shop asks guests for one: it is typed and
  // unproved, and a text to it costs the shop money.
  if (input.guestContact === "email") {
    if (!input.email) throw new BadRequestError({ messageKey: "checkout.email_required" });
    return { email: input.email, phone: null };
  }
  const phone = await typedPhone(input.phone);
  if (input.guestContact === "phone" && !phone) {
    throw new ValidationError(
      { phone: "checkout.phone_required" },
      { messageKey: "checkout.phone_required" },
    );
  }
  if (!phone && !input.email) {
    throw new ValidationError(
      { email: "checkout.contact_required", phone: "checkout.contact_required" },
      { messageKey: "checkout.contact_required" },
    );
  }
  return { email: input.email, phone };
}

/**
 * Where an order's notice goes, for `notify()`: its email by email, its phone
 * by text, and the account behind it, if any, in its inbox and on its devices.
 *
 * An order placed with an email alone sends its text to the account's own
 * phone, as it did before orders had one. A guest has no account, so no inbox.
 */
export function orderRecipients(order: {
  id: string;
  userId: string | null;
  email: string | null;
  phone: string | null;
  locale?: string | null;
}): Pick<NotifyOptions, "user" | "accounts" | "accountKinds" | "anonymous" | "addressesByKind"> {
  if (order.userId) return recordRecipients(order);
  return {
    anonymous: contactRecipients(order).user.map((address) => ({
      address,
      originType: "order",
      originId: order.id,
      ...(order.locale ? { locale: order.locale } : {}),
    })),
    accountKinds: ["inbox", "push"],
    addressesByKind: true,
  };
}

/**
 * "We have your order" (#69), once the order is placed: by its buyer, or by an
 * operator who finalised it. An order marked silent says nothing, and a notice
 * that fails never fails the order.
 */
export async function notifyOrderPlaced(order: {
  id: string;
  orderNumber: string;
  userId: string | null;
  email: string | null;
  phone: string | null;
  locale: string | null;
  totalCents: number;
  currency: string;
  notificationsSuppressed: boolean;
}): Promise<void> {
  if (order.notificationsSuppressed) return;
  try {
    await notify(
      "order.placed",
      {
        orderNumber: order.orderNumber,
        formattedTotal: await formatAmountForMessage(order.totalCents, order.currency),
      },
      {
        ...orderRecipients(order),
        ...(order.locale ? { locale: order.locale } : {}),
        dedupeKey: `order.placed-${order.id}`,
      },
    );
  } catch (err) {
    logger.error({ err, orderId: order.id }, "order-placed notification failed");
  }
}
