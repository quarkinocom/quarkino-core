import type { WalletDepositStatus } from "../../generated/prisma/client.js";
import {
  WALLET_DEPOSIT_PAYMENTS,
  type DepositPaymentView,
  type DepositPayments,
} from "../../modules/wallet/public/points.js";
import {
  countWalletDeposits,
  findWalletDepositIn,
  findWalletDepositWithOwner,
  listWalletDepositsAfter,
  type WalletDepositWithOwner,
} from "../../repositories/wallet/wallet-deposit.repository.js";
import { findWalletById } from "../../repositories/wallet/wallet.repository.js";
import { BadRequestError, NotFoundError } from "../../utils/app-error.js";
import {
  cursorPage,
  cursorWhere,
  resolveCursor,
  type CursorPage,
  type CursorRequest,
} from "../../utils/cursor.js";
import { resolveAdminActors, unknownActor, type ActorRef } from "../actor/actor.js";
import { decorated } from "../decoration/registry.js";

/**
 * What a person bought as credit, and what became of each purchase
 * (M81 T81.10): the deposits of one wallet for the person it belongs to, and
 * of every wallet for staff, by cursor, and one deposit in full.
 *
 * A deposit is the wallet's row, and most of what a history shows is on it:
 * what is credited, what was paid, the product by the name it had, the store
 * or the method. The payment itself is not the wallet's. Its tracking code,
 * its own status and the reason an operator refused it are asked of whoever
 * took it (`wallet.deposit.payments`), once for a page; where nobody answers,
 * a deposit shows what the wallet knows and `payment` is null.
 *
 * A wallet or a deposit that is somebody else's is answered as one that does
 * not exist, so a guessed id learns nothing.
 */

/** Each list's cursor is signed for that list: a person's cannot be replayed on the staff's. */
const MY_DEPOSITS_LIST = "wallet.deposits";
const ALL_DEPOSITS_LIST = "wallet.deposits.admin";

export const WALLET_DEPOSIT_STATUSES = [
  "PENDING",
  "PAID",
  "FAILED",
  "CANCELLED",
  "SUPERSEDED",
  "REVERSED",
] as const satisfies readonly WalletDepositStatus[];

/** How a deposit is paid for: at a store, or through a payment method the instance takes. */
export type DepositPaidBy =
  { kind: "store"; providerKey: string } | { kind: "method"; key: string; label: string | null };

export interface DepositView {
  depositId: string;
  walletId: string;
  status: WalletDepositStatus;
  /** What is credited, in the wallet's currency. */
  amountMinor: number;
  currencyCode: string;
  /** What is paid: a product's price in the price's currency, or the amount itself. */
  priceMinor: number;
  priceCurrencyCode: string;
  /** The product, by the key and the title it had when the deposit was opened. */
  product: { key: string; title: string | null } | null;
  paidBy: DepositPaidBy | null;
  /** The latest payment for it, where the instance took one. */
  payment: { trackingCode: string | null; status: string } | null;
  /** What the payer was told when a person refused the payment. */
  rejectReason: string | null;
  /** The ledger entry that credited it, once it is paid. */
  entryId: string | null;
  createdAt: string;
  paidAt: string | null;
}

/** A deposit and the id of whose wallet it is in: what both doors are built from. */
interface OwnedDepositView extends DepositView, DepositRefundView {
  userId: string | null;
}

/** What staff are answered: the same, whose wallet it is, and who that is. */
export interface StaffDepositView extends OwnedDepositView {
  /** The owner as the back office names a person; null for a wallet nobody owns. */
  user: ActorRef | null;
}

/** What only staff are told of a deposit whose payment was refunded (#348). */
interface DepositRefundView {
  /** How much of `amountMinor` has been taken back. */
  reversedMinor: number;
  refundReportedAt: string | null;
}

const noPayments: DepositPayments = () => Promise.resolve(new Map());

/** The payments of a page of deposits, asked once. Nothing is asked for an empty page. */
async function paymentsOf(
  deposits: readonly WalletDepositWithOwner[],
): Promise<ReadonlyMap<string, DepositPaymentView>> {
  // A deposit bought at a store has no payment here, and is not asked about.
  const ids = deposits.filter((d) => d.receiptProviderKey === null).map((d) => d.id);
  if (ids.length === 0) return new Map();
  return decorated(WALLET_DEPOSIT_PAYMENTS, noPayments)(ids);
}

function paidByOf(
  deposit: WalletDepositWithOwner,
  payment: DepositPaymentView | undefined,
): DepositPaidBy | null {
  if (deposit.receiptProviderKey !== null) {
    return { kind: "store", providerKey: deposit.receiptProviderKey };
  }
  // The payment's own word where there is one: it carries the name the payer
  // chose the method by. The deposit's column is the same key, kept for the
  // staff's filter and for an instance whose payments module was taken out.
  if (payment) return { kind: "method", key: payment.method.key, label: payment.method.label };
  if (deposit.paymentMethodKey !== null) {
    return { kind: "method", key: deposit.paymentMethodKey, label: null };
  }
  return null;
}

function toView(
  deposit: WalletDepositWithOwner,
  payment: DepositPaymentView | undefined,
): OwnedDepositView {
  return {
    depositId: deposit.id,
    walletId: deposit.walletId,
    userId: deposit.wallet.ownerUserId,
    status: deposit.status,
    amountMinor: deposit.amountMinor,
    currencyCode: deposit.currencyCode,
    priceMinor: deposit.priceMinor ?? deposit.amountMinor,
    priceCurrencyCode: deposit.priceCurrencyCode ?? deposit.currencyCode,
    product:
      deposit.productKey !== null ? { key: deposit.productKey, title: deposit.productTitle } : null,
    paidBy: paidByOf(deposit, payment),
    payment: payment ? { trackingCode: payment.trackingCode, status: payment.status } : null,
    rejectReason: payment?.rejectReason ?? null,
    entryId: deposit.creditedEntryId,
    reversedMinor: deposit.reversedMinor,
    refundReportedAt: deposit.refundReportedAt?.toISOString() ?? null,
    createdAt: deposit.createdAt.toISOString(),
    paidAt: deposit.paidAt ? deposit.paidAt.toISOString() : null,
  };
}

/** What a person is answered: their own deposit, which needs no owner on it, nor the staff's words on a refund. */
function withoutOwner(view: OwnedDepositView): DepositView {
  const { userId: _owner, reversedMinor: _taken, refundReportedAt: _reported, ...own } = view;
  return own;
}

/**
 * The owners of a page, named as the back office names a person (#545): one
 * batched read for the page, never one a row.
 */
async function withOwners(views: readonly OwnedDepositView[]): Promise<StaffDepositView[]> {
  const actors = await resolveAdminActors(views.map((view) => view.userId));
  return views.map((view) => ({
    ...view,
    user: view.userId ? (actors.get(view.userId) ?? unknownActor(view.userId)) : null,
  }));
}

/** The instants a range lies between. One that ends before it begins is the caller's mistake. */
function rangeOf(query: { from?: string | undefined; to?: string | undefined }): {
  from?: Date;
  to?: Date;
} {
  const from = query.from === undefined ? undefined : new Date(query.from);
  const to = query.to === undefined ? undefined : new Date(query.to);
  if (from && to && from.getTime() > to.getTime()) {
    throw new BadRequestError({ messageKey: "wallet.invalid_range" });
  }
  return { ...(from ? { from } : {}), ...(to ? { to } : {}) };
}

async function page(
  list: string,
  query: CursorRequest,
  filter: Parameters<typeof listWalletDepositsAfter>[0]["filter"],
): Promise<CursorPage<OwnedDepositView>> {
  const resolved = resolveCursor(list, query);
  const rows = await listWalletDepositsAfter({
    filter,
    after: cursorWhere(resolved.after, { key: "createdAt" }),
    take: resolved.take,
  });
  const cut = cursorPage(list, rows, resolved, (deposit) => ({
    key: deposit.createdAt,
    id: deposit.id,
  }));
  const payments = await paymentsOf(cut.items);
  return { ...cut, items: cut.items.map((deposit) => toView(deposit, payments.get(deposit.id))) };
}

/** The caller's own wallet, or the 404 a wallet that does not exist gets. */
async function ownWallet(userId: string, walletId: string): Promise<string> {
  const wallet = await findWalletById(walletId);
  if (!wallet || wallet.ownerUserId !== userId) {
    throw new NotFoundError({ messageKey: "wallet.not_found" });
  }
  return wallet.id;
}

export interface MyDepositsQuery extends CursorRequest {
  status?: WalletDepositStatus | undefined;
}

/** `GET /me/wallets/{id}/deposits`: the deposits of one of the caller's wallets, newest first. */
export async function listDepositsForCustomer(
  userId: string,
  walletId: string,
  query: MyDepositsQuery = {},
): Promise<CursorPage<DepositView>> {
  const own = await ownWallet(userId, walletId);
  const answered = await page(MY_DEPOSITS_LIST, query, { walletId: own, status: query.status });
  return { ...answered, items: answered.items.map(withoutOwner) };
}

/** `GET /me/wallets/{id}/deposits/{depositId}`: one of them, in full. */
export async function getDepositHistoryForCustomer(
  userId: string,
  walletId: string,
  depositId: string,
): Promise<DepositView> {
  const own = await ownWallet(userId, walletId);
  const deposit = await findWalletDepositIn(own, depositId);
  if (!deposit) throw new NotFoundError({ messageKey: "wallet.deposit_not_found" });
  return withoutOwner(toView(deposit, (await paymentsOf([deposit])).get(deposit.id)));
}

/** What narrows the staff's deposits, in the list and in its count. */
export interface StaffDepositFilter {
  status?: WalletDepositStatus | undefined;
  userId?: string | undefined;
  productKey?: string | undefined;
  method?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
}

export type StaffDepositsQuery = CursorRequest & StaffDepositFilter;

/**
 * `GET /admin/wallet/deposits`: every wallet's deposits, newest first. The
 * wallet is instance-wide by the owner's decision of 2026-08-24, so there is
 * no organisation to narrow this by: who may read it is who holds
 * `wallet_deposits.list`.
 */
export async function listDepositsForStaff(
  query: StaffDepositsQuery = {},
): Promise<CursorPage<StaffDepositView>> {
  const answered = await page(ALL_DEPOSITS_LIST, query, staffFilterOf(query));
  return { ...answered, items: await withOwners(answered.items) };
}

function staffFilterOf(query: StaffDepositFilter) {
  return {
    status: query.status,
    userId: query.userId,
    productKey: query.productKey,
    method: query.method,
    ...rangeOf(query),
  };
}

/**
 * `GET /admin/wallet/deposits/count`: how many deposits the same filters match
 * (#222). Asked apart from the list, which pages by cursor and has no total: a
 * feed that counted on every page would read the whole table each time.
 */
export async function countDepositsForStaff(query: StaffDepositFilter = {}): Promise<number> {
  return countWalletDeposits(staffFilterOf(query));
}

/** `GET /admin/wallet/deposits/{id}`: one deposit of any wallet. */
export async function getDepositForStaff(depositId: string): Promise<StaffDepositView> {
  const deposit = await findWalletDepositWithOwner(depositId);
  if (!deposit) throw new NotFoundError({ messageKey: "wallet.deposit_not_found" });
  const [view] = await withOwners([toView(deposit, (await paymentsOf([deposit])).get(deposit.id))]);
  return view as StaffDepositView;
}
