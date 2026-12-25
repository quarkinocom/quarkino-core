import { prisma } from "../../../database/prisma.js";
import type {
  Prisma,
  Wallet,
  WalletHold,
  WalletLedgerEntry,
} from "../../../generated/prisma/client.js";
import {
  appendEntryInTx,
  ensureWallet,
  findEntryByIdempotencyKey,
  sumCreditsForReference,
  listCreditsForReferences,
  findHoldByIdempotencyKey,
  findWalletById,
  listWalletsForUser,
  placeHoldInTx,
  keepHoldInTx,
  releaseHoldInTx,
  settleHoldInTx,
} from "../../../repositories/wallet/wallet.repository.js";
import { decorated } from "../../../services/decoration/registry.js";
import {
  AUTO_WALLET_TITLE,
  autoWalletCode,
  getHoldMaxAgeMs,
} from "../../../services/wallet/wallet.service.js";
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
  ServiceUnavailableError,
} from "../../../utils/app-error.js";
import { storedKind } from "./entry-kinds.js";
import { WALLET_CHARGE_GUARD } from "./points.js";

/**
 * The wallet, as another module uses it (M80 T80.3).
 *
 * "From outside, in projects, we must be able to add to it and take from it":
 * this is the one place that is done from. A module that charges for its own
 * service calls {@link walletApi} and nothing else under the wallet, and what
 * it cannot do here it cannot do: move money without an idempotency key, write
 * an entry of a kind nobody declared, or reach a wallet by an id it was handed
 * rather than by the person who owns it.
 *
 * Every function has an `…InTx` twin that takes the caller's transaction, so a
 * module's own row and the ledger entry commit together or not at all. The
 * wallet row itself is found, and created where a credit needs one, outside
 * that transaction: a wallet that exists is not something a rollback should
 * take back, and the owner must therefore be committed before the call.
 */

/**
 * Whose wallet. A module names the person; the wallet in the currency asked for
 * is theirs by default. `walletId` narrows it to one of their wallets where a
 * person has several in a currency and chose: it is checked against the owner,
 * and one that is somebody else's is `wallet.not_found`, not a charge.
 */
export interface WalletOwner {
  readonly userId: string;
  readonly walletId?: string | null;
}

/** The calling module's own record a movement is about: its type, and its id. */
export interface WalletReference {
  readonly type: string;
  readonly id: string;
}

export interface WalletMoveInput {
  owner: WalletOwner;
  /** ISO 4217, upper case. */
  currencyCode: string;
  /** A positive integer, in the currency's minor unit. */
  amountMinor: number;
  /** A kind the calling module declared (`defineWalletEntryKind`), by its key. */
  kind: string;
  reference: WalletReference;
  /**
   * What makes a repeat the same request. Required: a retried call, a redelivered
   * job and a double tap must all be one movement. Unique across the ledger, so
   * a module begins its keys with its own name.
   */
  idempotencyKey: string;
  /** A line a statement can show beside the entry. */
  reason?: string | null;
}

export interface WalletMove {
  entry: WalletLedgerEntry;
  /** False when the key had already been applied: nothing moved this time. */
  created: boolean;
  /** The wallet's settled balance after the entry. */
  balanceMinor: number;
  walletId: string;
}

export interface WalletHoldResult {
  hold: WalletHold;
  created: boolean;
  walletId: string;
}

export interface WalletCapture {
  hold: WalletHold;
  /** The debit the capture wrote; the first one, when the hold was captured before. */
  entry: WalletLedgerEntry | null;
}

export interface RefundChargeInput {
  /** The key the charge was made with. */
  idempotencyKey: string;
  /** The kind the credit is written with: a refund is its own fact. */
  kind: string;
  reason?: string | null;
}

export interface HoldOptions {
  /**
   * How long the hold may stay unresolved before the sweep gives it back. The
   * `wallet_hold_max_age_minutes` setting where it is not said. `null` for a
   * hold its owner resolves on its own clock and the sweep must never touch:
   * say so only where something else is certain to resolve it. A hold placed
   * before the record that resolves it exists is not that case; place it with
   * an expiry and call `keepOpenInTx` when the record is written.
   */
  expiresInMs?: number | null;
}

export interface WithChargeOptions {
  /** How long the work may run before the hold is given back. */
  timeoutMs: number;
}

type Tx = Prisma.TransactionClient;

/** What a reference may be: the bounds the wallet's events state it within. */
const REFERENCE_TYPE_MAX = 100;
const REFERENCE_ID_MAX = 191;

function assertInput(input: { idempotencyKey: string; reference?: WalletReference }): void {
  if (typeof input.idempotencyKey !== "string" || input.idempotencyKey.trim() === "") {
    throw new BadRequestError({ messageKey: "wallet.idempotency_key_required" });
  }
  if (
    input.reference &&
    (!input.reference.type ||
      !input.reference.id ||
      input.reference.type.length > REFERENCE_TYPE_MAX ||
      input.reference.id.length > REFERENCE_ID_MAX)
  ) {
    throw new BadRequestError({ messageKey: "wallet.reference_required" });
  }
}

/** One of the owner's wallets by id, or nothing: never another person's. */
async function ownedWallet(owner: WalletOwner, currencyCode: string): Promise<Wallet | null> {
  if (!owner.walletId) return null;
  const wallet = await findWalletById(owner.walletId);
  if (!wallet || wallet.ownerUserId !== owner.userId) {
    throw new NotFoundError({ messageKey: "wallet.not_found" });
  }
  if (wallet.currencyCode !== currencyCode) {
    throw new ConflictError({ messageKey: "wallet.currency_mismatch" });
  }
  return wallet;
}

async function defaultWallet(userId: string, currencyCode: string): Promise<Wallet | null> {
  const wallets = await listWalletsForUser(userId);
  return (
    wallets.find((w) => w.currencyCode === currencyCode && w.isDefault) ??
    wallets.find((w) => w.currencyCode === currencyCode) ??
    null
  );
}

/**
 * The wallet money is taken from. It has to exist and be open: a person with
 * no wallet in the currency has nothing to take, and a frozen wallet gives
 * nothing out.
 */
async function walletToDebit(owner: WalletOwner, currencyCode: string): Promise<Wallet> {
  const wallet =
    (await ownedWallet(owner, currencyCode)) ?? (await defaultWallet(owner.userId, currencyCode));
  if (!wallet) throw new NotFoundError({ messageKey: "wallet.no_wallet" });
  if (wallet.status !== "ACTIVE") throw new ConflictError({ messageKey: "wallet.frozen" });
  return wallet;
}

/**
 * The wallet money is put into: the person's own in that currency, opened for
 * them when they have none. A frozen wallet still receives.
 */
async function walletToCredit(owner: WalletOwner, currencyCode: string): Promise<Wallet> {
  const existing =
    (await ownedWallet(owner, currencyCode)) ?? (await defaultWallet(owner.userId, currencyCode));
  if (existing) return existing;
  const any = await listWalletsForUser(owner.userId);
  return ensureWallet({
    ownerUserId: owner.userId,
    currencyCode,
    code: autoWalletCode(currencyCode),
    title: AUTO_WALLET_TITLE,
    purpose: "store_credit",
    isDefault: any.length === 0,
  });
}

const allowed = (): Promise<void> => Promise.resolve();

/**
 * Ask whoever has a reason to refuse this charge (`wallet.charge.guard`),
 * before the wallet is locked. A movement that key already made is not asked
 * about again: a retry of a charge that went through must find it, not a limit
 * the charge itself used up.
 */
async function assertAllowed(
  tx: Tx,
  operation: "charge" | "hold",
  wallet: Wallet,
  input: WalletMoveInput,
): Promise<void> {
  const made =
    operation === "charge"
      ? await findEntryByIdempotencyKey(input.idempotencyKey, tx)
      : await findHoldByIdempotencyKey(input.idempotencyKey, tx);
  if (made) return;
  await decorated(
    WALLET_CHARGE_GUARD,
    allowed,
  )({
    operation,
    userId: input.owner.userId,
    walletId: wallet.id,
    currencyCode: wallet.currencyCode,
    amountMinor: input.amountMinor,
    kind: input.kind.toLowerCase(),
    reference: { type: input.reference.type, id: input.reference.id },
  });
}

function entryInput(wallet: Wallet, direction: "DEBIT" | "CREDIT", input: WalletMoveInput) {
  return {
    walletId: wallet.id,
    direction,
    amountMinor: input.amountMinor,
    kind: storedKind(input.kind),
    reason: input.reason ?? null,
    referenceType: input.reference.type,
    referenceId: input.reference.id,
    idempotencyKey: input.idempotencyKey,
  } as const;
}

async function chargeInTx(tx: Tx, input: WalletMoveInput): Promise<WalletMove> {
  assertInput(input);
  const wallet = await walletToDebit(input.owner, input.currencyCode);
  await assertAllowed(tx, "charge", wallet, input);
  const result = await appendEntryInTx(tx, entryInput(wallet, "DEBIT", input));
  return { ...result, walletId: wallet.id };
}

async function creditInTx(tx: Tx, input: WalletMoveInput): Promise<WalletMove> {
  assertInput(input);
  const wallet = await walletToCredit(input.owner, input.currencyCode);
  const result = await appendEntryInTx(tx, entryInput(wallet, "CREDIT", input));
  return { ...result, walletId: wallet.id };
}

/** What was credited about one record under one kind, but for one key. */
function creditedForInTx(
  tx: Tx,
  input: { reference: WalletMoveInput["reference"]; kind: string; exceptKey?: string },
): Promise<number> {
  return sumCreditsForReference(
    {
      referenceType: input.reference.type,
      referenceId: input.reference.id,
      kind: storedKind(input.kind),
      ...(input.exceptKey ? { exceptKey: input.exceptKey } : {}),
    },
    tx,
  );
}

/** The key a charge's refund is written under: one refund per charge, by construction. */
const refundKey = (chargeKey: string): string => `refund:${chargeKey}`;

async function refundChargeInTx(tx: Tx, input: RefundChargeInput): Promise<WalletMove> {
  assertInput(input);
  const charge = await findEntryByIdempotencyKey(input.idempotencyKey, tx);
  // A credit made with that key is not a charge, and "refunding" it would pay
  // the person a second time.
  if (!charge || charge.direction !== "DEBIT") {
    throw new NotFoundError({ messageKey: "wallet.charge_not_found" });
  }
  const result = await appendEntryInTx(tx, {
    walletId: charge.walletId,
    direction: "CREDIT",
    amountMinor: charge.amountMinor,
    kind: storedKind(input.kind),
    reason: input.reason ?? null,
    orderId: charge.orderId,
    referenceType: charge.referenceType,
    referenceId: charge.referenceId,
    idempotencyKey: refundKey(input.idempotencyKey),
  });
  return { ...result, walletId: charge.walletId };
}

async function expiryOf(options: HoldOptions): Promise<Date | null> {
  if (options.expiresInMs === null) return null;
  const ms = options.expiresInMs ?? (await getHoldMaxAgeMs());
  if (!Number.isFinite(ms) || ms <= 0) {
    throw new BadRequestError({ messageKey: "wallet.invalid_timeout" });
  }
  return new Date(Date.now() + ms);
}

async function holdInTx(
  tx: Tx,
  input: WalletMoveInput,
  options: HoldOptions = {},
): Promise<WalletHoldResult> {
  assertInput(input);
  const wallet = await walletToDebit(input.owner, input.currencyCode);
  await assertAllowed(tx, "hold", wallet, input);
  const result = await placeHoldInTx(tx, {
    expiresAt: await expiryOf(options),
    walletId: wallet.id,
    amountMinor: input.amountMinor,
    kind: storedKind(input.kind),
    reason: input.reason ?? null,
    referenceType: input.reference.type,
    referenceId: input.reference.id,
    idempotencyKey: input.idempotencyKey,
  });
  return { ...result, walletId: wallet.id };
}

export interface CaptureDetail {
  /** Take less than was held; the rest is free again. */
  amountMinor?: number;
  reason?: string | null;
  /** The kind the debit is written with, for a hold that named another or none. */
  kind?: string;
  /**
   * The record the debit is about, where it is not the one the hold was placed
   * for: a hold is placed for a basket, and what it pays is the order.
   */
  reference?: WalletReference;
}

function captureInTx(tx: Tx, holdId: string, detail: CaptureDetail = {}): Promise<WalletCapture> {
  if (detail.reference) assertInput({ idempotencyKey: holdId, reference: detail.reference });
  return settleHoldInTx(tx, holdId, {
    amountMinor: detail.amountMinor ?? null,
    ...(detail.reason === undefined ? {} : { reason: detail.reason }),
    ...(detail.kind === undefined ? {} : { kind: storedKind(detail.kind) }),
    ...(detail.reference
      ? { referenceType: detail.reference.type, referenceId: detail.reference.id }
      : {}),
  });
}

function releaseInTx(tx: Tx, holdId: string): Promise<WalletHold> {
  return releaseHoldInTx(tx, holdId);
}

async function keepOpenInTx(tx: Tx, holdId: string): Promise<void> {
  if (!(await keepHoldInTx(tx, holdId))) {
    throw new ConflictError({ messageKey: "wallet.hold_not_active" });
  }
}

const own = <T>(work: (tx: Tx) => Promise<T>): Promise<T> => prisma.$transaction(work);

const TIMED_OUT = Symbol("wallet.charge_timed_out");

/** What a `withCharge` hold outlives its own timeout by: time to capture or release. */
const EXPIRY_MARGIN_MS = 60_000;

/**
 * Hold, do the work, take the money when the work is done and give it back
 * when it is not: a call that costs something, in one call.
 *
 * The work runs outside any transaction, because it is usually a request to
 * somebody else's service and a transaction is not held open across one. That
 * is why this is a hold and not a charge: between the two the money is set
 * aside, not gone, and a process that dies in the middle leaves a hold the
 * sweep gives back rather than a debit nobody can explain.
 *
 * One key is one run. A second call with a key whose hold exists is refused,
 * since it cannot be answered with the first run's result: an active hold is
 * `wallet.charge_in_progress`, a resolved one `wallet.hold_not_active`.
 */
async function withCharge<T>(
  input: WalletMoveInput,
  work: (charge: { holdId: string; walletId: string }) => Promise<T>,
  options: WithChargeOptions,
): Promise<T> {
  if (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0) {
    throw new BadRequestError({ messageKey: "wallet.invalid_timeout" });
  }
  // Good for as long as any hold is, and never for less than the work may
  // take: a sweep that released it mid-call would turn a slow answer into a
  // free one.
  const expiresInMs = Math.max(await getHoldMaxAgeMs(), options.timeoutMs + EXPIRY_MARGIN_MS);
  const { hold, created, walletId } = await own((tx) => holdInTx(tx, input, { expiresInMs }));
  if (!created) {
    throw new ConflictError({
      messageKey: hold.status === "ACTIVE" ? "wallet.charge_in_progress" : "wallet.hold_not_active",
    });
  }

  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), options.timeoutMs);
  });
  const running = work({ holdId: hold.id, walletId });
  // The work may still settle after the timeout has answered. Nothing waits for
  // it then, and a rejection nobody waits for must not take the process down.
  running.catch(() => undefined);

  let outcome: T | typeof TIMED_OUT;
  try {
    outcome = await Promise.race([running, timeout]);
  } catch (error) {
    // The caller sees the work's own error. A release that fails as well is
    // left to the sweep: reporting it would hide what actually went wrong.
    await own((tx) => releaseInTx(tx, hold.id)).catch(() => undefined);
    throw error;
  } finally {
    clearTimeout(timer);
  }

  if (outcome === TIMED_OUT) {
    await own((tx) => releaseInTx(tx, hold.id)).catch(() => undefined);
    // Released above, so a late result finds no active hold to capture: the
    // capture is this function's, and this function has stopped.
    throw new ServiceUnavailableError({ messageKey: "wallet.charge_timed_out" });
  }
  await own((tx) => captureInTx(tx, hold.id));
  return outcome;
}

export const walletApi = {
  /** Take money, or refuse with `wallet.insufficient_funds`. */
  charge: (input: WalletMoveInput): Promise<WalletMove> => own((tx) => chargeInTx(tx, input)),
  chargeInTx,
  /** Give money: a grant, a top-up a module confirmed, a refund it decides itself. */
  credit: (input: WalletMoveInput): Promise<WalletMove> => own((tx) => creditInTx(tx, input)),
  creditInTx,
  /** How much was given about one record, so a second giver returns only the rest. */
  creditedForInTx,
  /**
   * Each credit given about any of several records under one kind, oldest
   * first, in one read: what a page of them shows (an order's store-credit
   * refunds). Its amount, the wallet's currency and its time, nothing else.
   */
  creditsFor: (input: {
    reference: { type: string; ids: readonly string[] };
    kind: string;
  }): ReturnType<typeof listCreditsForReferences> =>
    listCreditsForReferences({
      referenceType: input.reference.type,
      referenceIds: input.reference.ids,
      kind: storedKind(input.kind),
    }),
  /** Give back exactly what the charge with that key took: once, however often asked. */
  refundCharge: (input: RefundChargeInput): Promise<WalletMove> =>
    own((tx) => refundChargeInTx(tx, input)),
  refundChargeInTx,
  /** Set money aside without spending it. */
  hold: (input: WalletMoveInput, options?: HoldOptions): Promise<WalletHoldResult> =>
    own((tx) => holdInTx(tx, input, options)),
  holdInTx,
  /** Spend what a hold set aside, or a part of it; the rest is free again. */
  capture: (holdId: string, detail?: CaptureDetail): Promise<WalletCapture> =>
    own((tx) => captureInTx(tx, holdId, detail)),
  captureInTx,
  /** Give a hold back. A hold already resolved is left as it is. */
  release: (holdId: string): Promise<WalletHold> => own((tx) => releaseInTx(tx, holdId)),
  releaseInTx,
  /**
   * Give back a hold no record has taken onto its own clock (`keepOpenInTx`).
   * For a caller that shares a hold by key with another run of itself, and must
   * not release what the other run's record now rests on.
   */
  releaseUnlessKept: (holdId: string): Promise<WalletHold> =>
    own((tx) => releaseHoldInTx(tx, holdId, { unlessKept: true })),
  /**
   * Take a hold onto its owner's clock, in the transaction that writes the
   * record which will resolve it: the hold loses its expiry and the sweep no
   * longer touches it. Until then a hold keeps the expiry it was placed with,
   * so a caller that dies before its record exists strands nothing.
   * `wallet.hold_not_active` when the hold was given back first; the caller's
   * transaction then rolls back with it.
   */
  keepOpenInTx,
  withCharge,
  /**
   * The hold a key placed, whatever became of it, or nothing. For a caller
   * that retries under its own key and must know whether the hold it would be
   * handed back is still one it can use.
   */
  findHold: (idempotencyKey: string): Promise<WalletHold | null> =>
    findHoldByIdempotencyKey(idempotencyKey),
} as const;

export type WalletApi = typeof walletApi;
