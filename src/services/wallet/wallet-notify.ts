import { notify } from "../notifications/notify.js";
import { findUserById } from "../../repositories/user/user.repository.js";
import { formatAmountForMessage, formatPlainAmount } from "../currency/format-amount.js";
import { tellEntryReason } from "../../modules/wallet/public/entry-reasons.js";
import { getDefaultLocale, isEnabledLocale } from "../i18n/locale-settings.js";
import type { WalletDirection } from "../../generated/prisma/client.js";

/**
 * Tell a customer their wallet balance moved (M29 T29.18). Fired once per ledger
 * entry — deduped by the entry id, so a retried producer or a redelivered webhook
 * never double-notifies (AC8). Fire-and-forget: `notify` never throws into its
 * caller, so a slow channel can't touch the money path. The payload carries only
 * the amount, currency and new balance — no rule blob, no secret (AC11).
 */
export async function notifyWalletBalanceChange(input: {
  entryId: string;
  ownerUserId: string | null;
  direction: WalletDirection;
  amountMinor: number;
  balanceMinor: number;
  currencyCode: string;
  /** The entry's kind, as the ledger stores it: whose words `reason` holds. */
  kind: string;
  reason: string | null;
}): Promise<void> {
  if (!input.ownerUserId) return; // an org-owned wallet has no person to email
  const user = await findUserById(input.ownerUserId);
  if (!user?.email) return;
  // The language `notify` renders this person's message in.
  const theirs = user.panelLocale ?? user.locale;
  const locale = (await isEnabledLocale(theirs)) ? theirs : await getDefaultLocale();

  await notify(
    input.direction === "CREDIT" ? "wallet.credited" : "wallet.debited",
    {
      amount: await formatPlainAmount(input.amountMinor, input.currencyCode),
      currency: input.currencyCode,
      balance: await formatPlainAmount(input.balanceMinor, input.currencyCode),
      formattedAmount: await formatAmountForMessage(input.amountMinor, input.currencyCode),
      formattedBalance: await formatAmountForMessage(input.balanceMinor, input.currencyCode),
      reason: tellEntryReason(input, locale) ?? "",
    },
    { user: user.email, dedupeKey: `wallet-entry:${input.entryId}` },
  );
}
