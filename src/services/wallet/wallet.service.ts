import type { FastifyBaseLogger } from "fastify";
import type { Wallet, WalletDirection } from "../../generated/prisma/client.js";
import { resolveSettingValues } from "../settings/setting-resolution.js";
import {
  appendEntry,
  ensureWallet,
  ensureWalletReporting,
  findLedgerEntryByKey,
  findWalletById,
  getWalletSummary,
  listWalletEntriesPage,
  listWalletsPage,
  listWalletsForUser,
  setWalletStatus,
  summariseWallets,
  type WalletSummary,
} from "../../repositories/wallet/wallet.repository.js";
import { findUserById, listAllUserIds } from "../../repositories/user/user.repository.js";
import { notifyWalletBalanceChange } from "./wallet-notify.js";
import { resolveAdminActors, unknownActor, type ActorRef } from "../actor/actor.js";
import { decorated } from "../decoration/registry.js";
import { WALLET_PROVISION_PLAN, type WalletPlan } from "../../modules/wallet/public/points.js";
import { isFeatureEnabled } from "../features/feature-flags.service.js";
import { findCurrency, getDefaultCurrency } from "../currency/currency.service.js";
import { recordAudit, AuditAction } from "../audit/audit.service.js";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "../../utils/app-error.js";
import { pageMeta } from "../../utils/pagination.js";
import { walletEntryListContract, walletListContract } from "../../models/wallet/wallet.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { listDateContext } from "../settings/report-settings.js";
import { resolveMessage } from "../../i18n/message-catalog.js";

/**
 * The customer-wallet service (M29 T29.17) — orchestration on top of the
 * money-safe repository: auto-provisioning, the customer's own views, and admin
 * adjustments. The repository owns the invariants; this owns the policy.
 *
 * Auto-provisioning follows the owner's rule that a user must never be left
 * without a wallet while the module is on. Two mechanisms guarantee it: eager
 * provisioning at registration, and — the belt to that suspenders — a lazy
 * ensure on every read, so a user created before the feature was turned on (or
 * one a hook somehow missed) still gets their wallet the moment they look.
 */

export const WALLET_FEATURE = "wallet";
export const WALLET_AUTO_PROVISION_KEY = "wallet_auto_provision";
export const WALLET_AUTO_CURRENCIES_KEY = "wallet_auto_currencies";

export const WALLET_HOLD_MAX_AGE_KEY = "wallet_hold_max_age_minutes";
const DEFAULT_HOLD_MAX_AGE_MINUTES = 60;

/**
 * How long a hold a module placed may stay unresolved before the sweep gives
 * it back, in milliseconds. A value that is not a positive number is the
 * default: a hold that never expired would be the fault this exists to stop.
 */
export async function getHoldMaxAgeMs(): Promise<number> {
  const raw = (await resolveSettingValues([WALLET_HOLD_MAX_AGE_KEY])).get(WALLET_HOLD_MAX_AGE_KEY);
  const minutes = typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : null;
  return (minutes ?? DEFAULT_HOLD_MAX_AGE_MINUTES) * 60_000;
}

export interface WalletProvisionConfig {
  enabled: boolean;
  /** The currency codes a new user is given a wallet in. */
  currencies: string[];
}

/** The deterministic per-currency code for a user's auto-provisioned wallet. */
export function autoWalletCode(currencyCode: string): string {
  return `main-${currencyCode.toLowerCase()}`;
}

/**
 * The title an automatic wallet is stored with (#243). Stored because the
 * column needs one and every row made before this already carries it; never
 * served as it is. {@link walletTitle} reads it in the reader's language.
 */
export const AUTO_WALLET_TITLE = "Store credit";

/** The sentence an automatic wallet of each purpose is called by. */
const PURPOSE_TITLE_KEYS: Readonly<Record<string, string>> = {
  store_credit: "wallet.title.store_credit",
};

/**
 * What a wallet is called, in the reader's language (#243).
 *
 * A wallet the system opened (its stored title is {@link AUTO_WALLET_TITLE}
 * and its purpose has a sentence) is called by the message catalogue: a
 * Persian reader reads Persian, and an operator who wants another name writes
 * an override of `wallet.title.store_credit`, which every such wallet then
 * reads. A wallet an operator opened and named keeps the name it was given.
 * Rows made before this read the same way, with no migration: the title they
 * were stored with is the marker.
 */
export function walletTitle(
  wallet: { title: string; purpose: string | null },
  locale: string,
): string {
  const key = wallet.purpose ? PURPOSE_TITLE_KEYS[wallet.purpose] : undefined;
  if (!key || wallet.title !== AUTO_WALLET_TITLE) return wallet.title;
  return resolveMessage(key, locale, { fallback: wallet.title });
}

/**
 * Resolve the auto-provisioning policy from settings, falling back to sane
 * defaults: on, in the instance's default currency. An explicit currency list
 * (comma-separated codes) overrides the default.
 */
export async function getWalletProvisionConfig(): Promise<WalletProvisionConfig> {
  const rows = await resolveSettingValues([WALLET_AUTO_PROVISION_KEY, WALLET_AUTO_CURRENCIES_KEY]);
  const byKey = rows;

  const enabledRaw = byKey.get(WALLET_AUTO_PROVISION_KEY);
  const enabled = typeof enabledRaw === "boolean" ? enabledRaw : true;

  const currenciesRaw = byKey.get(WALLET_AUTO_CURRENCIES_KEY);
  let currencies: string[] = [];
  if (typeof currenciesRaw === "string" && currenciesRaw.trim() !== "") {
    currencies = currenciesRaw
      .split(",")
      .map((c) => c.trim().toUpperCase())
      .filter((c) => c.length > 0);
  }
  if (currencies.length === 0) {
    const def = await getDefaultCurrency().catch(() => null);
    currencies = [def?.code ?? "EUR"];
  }
  return { enabled, currencies };
}

/**
 * Ensure a user holds their auto-provisioned wallets. A no-op when the module is
 * off or provisioning is disabled; idempotent otherwise, so it is safe from a
 * registration hook, a backfill, and a lazy read alike. Best-effort at
 * registration: a hiccup here must never fail a sign-up (the lazy read recovers).
 */
/** The wallet's own answer to {@link WALLET_PROVISION_PLAN}: its two settings. */
async function settingsProvisionPlan(): Promise<readonly WalletPlan[]> {
  const config = await getWalletProvisionConfig();
  if (!config.enabled) return [];
  return config.currencies.map((currencyCode, index) => ({
    currencyCode,
    code: autoWalletCode(currencyCode),
    title: AUTO_WALLET_TITLE,
    purpose: "store_credit",
    isDefault: index === 0,
  }));
}

export async function provisionWalletsForUser(
  userId: string,
  opts: { logger?: FastifyBaseLogger } = {},
): Promise<Wallet[]> {
  if (!(await isFeatureEnabled(WALLET_FEATURE))) return [];
  const plan = await decorated(WALLET_PROVISION_PLAN, settingsProvisionPlan)({ userId });

  const wallets: Wallet[] = [];
  for (const planned of plan) {
    try {
      wallets.push(
        await ensureWallet({
          ownerUserId: userId,
          currencyCode: planned.currencyCode,
          code: planned.code,
          title: planned.title,
          purpose: planned.purpose ?? null,
          isDefault: planned.isDefault ?? false,
        }),
      );
    } catch (err) {
      opts.logger?.warn(
        { err, userId, currencyCode: planned.currencyCode },
        "wallet provisioning failed",
      );
    }
  }
  return wallets;
}

/**
 * 🔴 #943. A read that finds the counter and the ledger disagreeing says so in
 * the log, once per read, whichever door the read came through.
 *
 * The response carries `drifted` too, but a flag on a response is only seen if
 * somebody opens that wallet — and the wallets this happens to are the dormant,
 * frozen and under-investigation ones nobody opens. The log is the half that
 * does not wait for an operator. `warn`, not `error`: the money a customer can
 * actually spend is `availableMinor`, which is ledger-derived and therefore
 * still right; what is wrong is the counter beside it.
 */
function noteDrift(summaries: WalletSummary[], logger?: FastifyBaseLogger): void {
  if (!logger) return;
  for (const s of summaries) {
    if (!s.drifted) continue;
    logger.warn(
      {
        walletId: s.wallet.id,
        ownerUserId: s.wallet.ownerUserId,
        balanceMinor: s.wallet.balanceMinor,
        settledMinor: s.settledMinor,
        driftMinor: s.driftMinor,
      },
      "wallet balance drift observed on a read",
    );
  }
}

/**
 * A customer's wallets, each with its live figures. The customer's own read
 * provisions their wallets (lazily, as it always has); a staff read does not
 * (F-536): an operator who may only LIST must not write, and a customer who
 * never opened a wallet has none to show.
 */
export async function listWalletsForCustomer(
  userId: string,
  query: ListQueryInput = {},
  logger?: FastifyBaseLogger,
) {
  await provisionWalletsForUser(userId);
  return pageOfWallets(userId, query, logger);
}

async function pageOfWallets(
  userId: string | undefined,
  query: ListQueryInput,
  logger?: FastifyBaseLogger,
) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = walletListContract.resolve(query, dateContext);
  const { rows, total } = await listWalletsPage(userId, {
    filter: where,
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  const wallets = await summariseWallets(rows);
  noteDrift(wallets, logger);
  return { wallets, ...pageMeta(total, page) };
}

/** What staff are answered: a wallet's figures, and whose it is. */
export interface StaffWalletSummary extends WalletSummary {
  /** The owner as the back office names a person; null for a wallet nobody owns. */
  user: ActorRef | null;
}

/**
 * `GET /admin/wallets/`: one person's wallets, or without `userId` every wallet
 * of the instance (#222). The wallet is instance-wide by the owner's decision
 * of 2026-08-24, as `listDepositsForStaff` says, so no organisation narrows
 * it: who may read it is who holds `users.list`. Reading provisions nothing
 * (F-536).
 */
export async function listWalletsForStaff(
  query: ListQueryInput & { userId?: string } = {},
  logger?: FastifyBaseLogger,
) {
  const { userId, ...rest } = query;
  const answered = await pageOfWallets(userId, rest, logger);
  const actors = await resolveAdminActors(answered.wallets.map((one) => one.wallet.ownerUserId));
  const wallets: StaffWalletSummary[] = answered.wallets.map((one) => {
    const owner = one.wallet.ownerUserId;
    return { ...one, user: owner ? (actors.get(owner) ?? unknownActor(owner)) : null };
  });
  return { ...answered, wallets };
}

export interface WalletDetail extends WalletSummary {
  entries: Awaited<ReturnType<typeof listWalletEntriesPage>>["entries"];
  /** Ledger entries across ALL pages — never the length of `entries` (#531). */
  total: number;
  page: number;
  pageSize: number;
}

/** One wallet the customer owns, with recent history. A wrong owner is a 404. */
export async function getWalletForCustomer(
  userId: string,
  walletId: string,
  query: ListQueryInput = {},
  logger?: FastifyBaseLogger,
): Promise<WalletDetail> {
  const summary = await getWalletSummary(walletId);
  if (!summary || summary.wallet.ownerUserId !== userId) {
    throw new NotFoundError({ messageKey: "wallet.not_found" });
  }
  noteDrift([summary], logger);
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = walletEntryListContract.resolve(query, dateContext);
  // \u{1F534} One call, so `total` describes the set the rows came from (#855).
  const { entries, total } = await listWalletEntriesPage(walletId, {
    filter: where,
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  return { ...summary, entries, ...pageMeta(total, page) };
}

/**
 * The ledger key an operator's own idempotency key is written under (F-171).
 *
 * Every entry's key lives in one namespace, and the system writes keys of its own
 * (`deposit:<id>`, `hold-settle:<id>`, `transfer:<uuid>:out`). An operator who typed
 * `deposit:<id>` took a key the deposit's credit needs, and that credit was then
 * refused or answered with the operator's entry. An operator's key is prefixed
 * `admin:`, so no key they can type is one the system writes.
 *
 * Keys the operators already used were stored as typed, and a retry of one of
 * them must still be recognised as a retry, not applied again. So the key as
 * typed is looked up first: an entry under it that an operator's adjustment wrote
 * is the entry of this key, and it is used as it is stored. Nothing is rewritten.
 */
export const ADMIN_KEY_PREFIX = "admin:";

async function adminLedgerKey(typed: string | null | undefined): Promise<string | null> {
  if (!typed) return null;
  const old = await findLedgerEntryByKey(typed);
  if (old && old.kindKey === "ADMIN_ADJUST") return typed;
  return `${ADMIN_KEY_PREFIX}${typed}`;
}

export interface AdminAdjustInput {
  walletId: string;
  direction: WalletDirection;
  amountMinor: number;
  reason: string;
  adminId: string;
  idempotencyKey?: string | null;
}

/**
 * An admin credits or debits a wallet with a MANDATORY reason. A customer can
 * never reach this path — it is capability-gated at the route — so store credit
 * can only be minted by staff, and every adjustment is audited. The ledger's own
 * funds check still applies, so an admin cannot debit a wallet into the negative.
 *
 * ## Nobody adjusts their own balance (#942)
 *
 * Staff hold customer accounts too, and the route's gate says only "may this
 * person administer customers" — so before this refusal existed, anybody who
 * could open a customer record could mint themselves money and write their own
 * reason for it.
 *
 * It refuses BOTH directions, not just the credit. Separation of duties is a
 * rule about who may be on both sides of an entry, and a self-debit is the
 * cover-up half of the same act — an operator correcting a balance they were
 * not supposed to have. The reviewable question is "did anybody move their own
 * money", and a rule that only watches one direction cannot answer it.
 *
 * It applies to the install tier as well. This is not a privilege rule that a
 * bigger grant can outrank; it is a four-eyes rule, and an exemption for the
 * most powerful account is an exemption for the only account nobody can audit
 * from above. A second operator makes the adjustment, which is the control.
 */
export async function adminAdjustWallet(
  input: AdminAdjustInput,
  logger?: FastifyBaseLogger,
): Promise<WalletSummary> {
  if (!input.reason || input.reason.trim() === "") {
    throw new BadRequestError({ messageKey: "wallet.reason_required" });
  }
  const wallet = await findWalletById(input.walletId);
  if (!wallet) throw new NotFoundError({ messageKey: "wallet.not_found" });

  if (wallet.ownerUserId === input.adminId) {
    // Audited before it is refused. An attempt to mint credit for oneself is
    // the event worth reviewing whether or not it succeeded, and a refusal
    // that leaves no row is one nobody can review.
    await recordAudit(
      {
        actorId: input.adminId,
        action: AuditAction.WalletAdjustSelfRefused,
        targetType: "wallet",
        targetId: input.walletId,
        metadata: {
          direction: input.direction,
          amountMinor: input.amountMinor,
          ownerUserId: wallet.ownerUserId,
        },
      },
      logger,
    );
    throw new ForbiddenError({ messageKey: "wallet.cannot_adjust_own" });
  }

  const adjustment = await appendEntry({
    walletId: input.walletId,
    direction: input.direction,
    amountMinor: input.amountMinor,
    kind: "ADMIN_ADJUST",
    reason: input.reason.trim(),
    adminId: input.adminId,
    idempotencyKey: await adminLedgerKey(input.idempotencyKey),
  });
  if (adjustment.created) {
    await notifyWalletBalanceChange({
      entryId: adjustment.entry.id,
      ownerUserId: wallet.ownerUserId,
      direction: input.direction,
      amountMinor: input.amountMinor,
      balanceMinor: adjustment.balanceMinor,
      currencyCode: wallet.currencyCode,
      kind: "ADMIN_ADJUST",
      reason: input.reason.trim(),
    });

    // F-040: a repeat of the same key moved nothing, so it is no second adjustment.
    await recordAudit(
      {
        actorId: input.adminId,
        action: AuditAction.WalletAdjust,
        targetType: "wallet",
        targetId: input.walletId,
        metadata: {
          direction: input.direction,
          amountMinor: input.amountMinor,
          ownerUserId: wallet.ownerUserId,
          // F-040: why, and the entry it wrote.
          reason: input.reason.trim(),
          entryId: adjustment.entry.id,
        },
      },
      logger,
    );
  }

  const summary = await getWalletSummary(input.walletId);
  if (!summary) throw new NotFoundError({ messageKey: "wallet.not_found" });
  return summary;
}

// --- admin CRUD + backfill (M29 T29.17f) ------------------------------------

export interface AdminCreateWalletResult {
  summary: WalletSummary;
  /** False when the owner already had a wallet under that code: nothing was made. */
  created: boolean;
}

export interface AdminCreateWalletInput {
  ownerUserId: string;
  currencyCode: string;
  title: string;
  code?: string;
  purpose?: string | null;
  isDefault?: boolean;
}

/**
 * Staff open a named wallet for a customer — a second purpose-built purse beyond
 * the auto-provisioned default. The owner and the currency must be real ones;
 * the per-owner `code` is unique, so a repeat is idempotent rather than a
 * duplicate: the same owner, code and currency answers the wallet that is there
 * (and writes no creation audit), and the same code in another currency is a
 * 409, because the answer would be a wallet that is not the one asked for.
 */
export async function adminCreateWallet(
  input: AdminCreateWalletInput,
  adminId: string,
  logger?: FastifyBaseLogger,
): Promise<AdminCreateWalletResult> {
  // A currency the CALLER named, so an unknown one is a field error and not a
  // 404 (#859, `docs/api-contract-standards.md` §1). The comment that stood
  // here said "404s an unknown currency", which was true and was the defect.
  if (!(await findCurrency(input.currencyCode))) {
    throw new ValidationError(
      { currencyCode: "currency.not_found" },
      { messageKey: "currency.not_found", params: { code: input.currencyCode } },
    );
  }
  // The owner the CALLER named exists (F-535): the route documents a 404, and an
  // unknown id reached the insert and failed there.
  if (!(await findUserById(input.ownerUserId))) {
    throw new NotFoundError({ messageKey: "user.not_found" });
  }
  const code = input.code?.trim() || autoWalletCode(input.currencyCode);
  const { wallet, created } = await ensureWalletReporting({
    ownerUserId: input.ownerUserId,
    currencyCode: input.currencyCode,
    code,
    title: input.title,
    purpose: input.purpose ?? null,
    isDefault: input.isDefault ?? false,
    replacesDefault: true,
  });
  // The code was taken, in another currency (F-534): the wallet that is there is
  // not the one asked for, and answering it as a success hid that.
  if (!created && wallet.currencyCode !== input.currencyCode) {
    throw new ConflictError({
      messageKey: "wallet.code_taken_other_currency",
      params: { code, currency: wallet.currencyCode },
    });
  }
  // A creation that did not happen is not audited (F-534).
  if (created) {
    await recordAudit(
      {
        actorId: adminId,
        action: AuditAction.WalletCreate,
        targetType: "wallet",
        targetId: wallet.id,
        metadata: { ownerUserId: input.ownerUserId, currencyCode: input.currencyCode, code },
      },
      logger,
    );
  }
  const summary = await getWalletSummary(wallet.id);
  if (!summary) throw new NotFoundError({ messageKey: "wallet.not_found" });
  return { summary, created };
}

/** Freeze or reactivate a wallet, audited. A frozen wallet takes no spend. */
export async function adminSetWalletStatus(
  walletId: string,
  status: "ACTIVE" | "FROZEN",
  adminId: string,
  logger?: FastifyBaseLogger,
  reason?: string | null,
): Promise<WalletSummary> {
  const wallet = await findWalletById(walletId);
  if (!wallet) throw new NotFoundError({ messageKey: "wallet.not_found" });
  const why = reason?.trim() || null;
  await setWalletStatus(walletId, status, { reason: why, byId: adminId });
  await recordAudit(
    {
      actorId: adminId,
      action: AuditAction.WalletStatusChange,
      targetType: "wallet",
      targetId: walletId,
      metadata: { status, ownerUserId: wallet.ownerUserId, ...(why ? { reason: why } : {}) },
    },
    logger,
  );
  const summary = await getWalletSummary(walletId);
  if (!summary) throw new NotFoundError({ messageKey: "wallet.not_found" });
  return summary;
}

/** One wallet with its recent history, for staff — no owner check (admin view). */
export async function getWalletDetailForAdmin(
  walletId: string,
  query: ListQueryInput = {},
  logger?: FastifyBaseLogger,
): Promise<WalletDetail> {
  const summary = await getWalletSummary(walletId);
  if (!summary) throw new NotFoundError({ messageKey: "wallet.not_found" });
  noteDrift([summary], logger);
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = walletEntryListContract.resolve(query, dateContext);
  // \u{1F534} One call, so `total` describes the set the rows came from (#855).
  const { entries, total } = await listWalletEntriesPage(walletId, {
    filter: where,
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  return { ...summary, entries, ...pageMeta(total, page) };
}

/**
 * Provision the auto-wallets for EVERY existing user (a one-off after turning the
 * module on for an established instance). Idempotent per user and best-effort:
 * one user's failure never aborts the sweep. Returns how many users were swept.
 */
export async function backfillWalletsForAllUsers(
  adminId: string,
  logger?: FastifyBaseLogger,
): Promise<{ usersProcessed: number }> {
  const users = await listAllUserIds();
  for (const { id } of users) {
    await provisionWalletsForUser(id).catch((err) => {
      logger?.warn({ err, userId: id }, "wallet backfill: a user could not be provisioned");
    });
  }
  await recordAudit(
    {
      actorId: adminId,
      action: AuditAction.WalletBackfill,
      targetType: "wallet",
      targetId: "*",
      metadata: { usersProcessed: users.length },
    },
    logger,
  );
  return { usersProcessed: users.length };
}

export interface CheckoutWallet {
  wallet: Wallet;
  availableMinor: number;
}

/**
 * The wallet a customer pays an order with (M29 T29.17c). Provisions first, so a
 * user always has their default wallet, then:
 *
 *   - an explicit `requestedWalletId` must be theirs and in the order's currency
 *     — a mismatch is a 422 (`wallet.currency_mismatch`), never a silent skip,
 *     because the customer asked for that wallet specifically (AC8);
 *   - with no id, their default (or first) wallet in the order currency is used,
 *     and if they have none the order simply goes on card (returns null);
 *   - a frozen wallet is refused (explicit) or skipped (implicit).
 *
 * Returns the wallet plus its available balance so the caller can decide how
 * much to apply. NEVER moves money — that is the hold placed by checkout.
 */
export async function resolveCheckoutWallet(
  userId: string,
  orderCurrency: string,
  requestedWalletId?: string | null,
): Promise<CheckoutWallet | null> {
  await provisionWalletsForUser(userId);
  const wallets = await listWalletsForUser(userId);

  let wallet: Wallet | undefined;
  if (requestedWalletId) {
    wallet = wallets.find((w) => w.id === requestedWalletId);
    if (!wallet) throw new NotFoundError({ messageKey: "wallet.not_found" });
    if (wallet.currencyCode !== orderCurrency) {
      throw new ValidationError(
        { walletId: "wallet.currency_mismatch" },
        { messageKey: "wallet.currency_mismatch" },
      );
    }
    if (wallet.status !== "ACTIVE") {
      throw new ValidationError({ walletId: "wallet.frozen" }, { messageKey: "wallet.frozen" });
    }
  } else {
    wallet =
      wallets.find(
        (w) => w.currencyCode === orderCurrency && w.isDefault && w.status === "ACTIVE",
      ) ?? wallets.find((w) => w.currencyCode === orderCurrency && w.status === "ACTIVE");
    if (!wallet) return null;
  }

  const summary = await getWalletSummary(wallet.id);
  return { wallet, availableMinor: summary?.availableMinor ?? 0 };
}

/**
 * The wallet an order's refund or cashback is credited into (M29 T29.17c): the
 * wallet the order was paid from when it still matches the order currency, else
 * the customer's default wallet in that currency, provisioning one if they have
 * none. Returns a wallet id ready for a ledger CREDIT. Read-only + idempotent.
 */
export async function resolveOrderCreditWallet(
  userId: string,
  currencyCode: string,
  preferredWalletId?: string | null,
): Promise<string> {
  if (preferredWalletId) {
    const preferred = await findWalletById(preferredWalletId);
    if (preferred && preferred.ownerUserId === userId && preferred.currencyCode === currencyCode) {
      return preferred.id;
    }
  }
  const wallets = await listWalletsForUser(userId);
  const match =
    wallets.find((w) => w.currencyCode === currencyCode && w.isDefault) ??
    wallets.find((w) => w.currencyCode === currencyCode);
  if (match) return match.id;

  const created = await ensureWallet({
    ownerUserId: userId,
    currencyCode,
    code: autoWalletCode(currencyCode),
    title: AUTO_WALLET_TITLE,
    purpose: "store_credit",
    isDefault: wallets.length === 0,
  });
  return created.id;
}
