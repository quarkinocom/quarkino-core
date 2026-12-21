import { prisma } from "../../database/prisma.js";
import { logger } from "../../lib/logger.js";
import { Money } from "../../lib/money/money.js";
import { findCurrency } from "../currency/currency.service.js";
import { getDefaultLocale } from "../i18n/locale-settings.js";
import { contactAddressOf, contactLabelOf } from "../notifications/contact-address.js";
import { notify } from "../notifications/notify.js";

/**
 * What a member and the operators are told about a membership beyond its
 * lifecycle (F-234, F-525). Every send is swallowed on failure: a notice that
 * did not go out must not undo a card that was attached or a membership that
 * was bought.
 */

/**
 * An amount as a person reads it: the currency's symbol and separators, in the
 * member's own language (F-525). Falls back to the plain figure and code for a
 * currency the instance no longer has, rather than to nothing.
 */
export async function formatChargeAmount(
  amountMinor: number,
  currencyCode: string,
  locale: string | null,
): Promise<string> {
  const currency = await findCurrency(currencyCode);
  if (!currency) return `${amountMinor} ${currencyCode}`;
  return Money.of(amountMinor, currency).format(locale ?? (await getDefaultLocale()));
}

/** How a card is named in a message: the provider's own words, never assembled further. */
export function cardLabel(card: {
  displayBrand: string | null;
  displayLast4: string | null;
}): string {
  const brand = card.displayBrand ?? "card";
  return card.displayLast4 ? `${brand} ${card.displayLast4}` : brand;
}

/** The member's card changed: attached to a membership, replaced, or no longer usable. */
export async function notifyMandateChanged(mandateId: string, change: string): Promise<void> {
  try {
    const mandate = await prisma.paymentMandate.findUnique({
      where: { id: mandateId },
      select: {
        displayBrand: true,
        displayLast4: true,
        user: { select: { email: true, phone: true, firstName: true } },
      },
    });
    if (!mandate) return;
    await notify(
      "membership.mandate_changed",
      { firstName: mandate.user.firstName ?? "", card: cardLabel(mandate) },
      {
        user: contactAddressOf(mandate.user),
        dedupeKey: `membership.mandate_changed-${mandateId}-${change}`,
      },
    );
  } catch (error) {
    logger.warn({ mandateId, change, error }, "the card-changed notice failed");
  }
}

/** The operators hear that a membership was taken. */
export async function notifyNewMember(subscriptionId: string): Promise<void> {
  try {
    const row = await prisma.subscription.findUnique({
      where: { id: subscriptionId },
      select: {
        plan: { select: { name: true } },
        user: { select: { email: true, phone: true } },
      },
    });
    if (!row) return;
    await notify(
      "membership.new_member.ops",
      { planName: row.plan.name, customerEmail: contactLabelOf(row.user) },
      { dedupeKey: `membership.new_member.ops-${subscriptionId}` },
    );
  } catch (error) {
    logger.warn({ subscriptionId, error }, "the new-member notice failed");
  }
}
