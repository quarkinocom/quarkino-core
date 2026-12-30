import { AuditAction, recordAudit } from "../audit/audit.service.js";
import { createHash, randomBytes } from "node:crypto";
import { prisma } from "../../database/prisma.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import type { WalletDeposit, WalletTopUpProduct } from "../../generated/prisma/client.js";
import { logger } from "../../lib/logger.js";
import { walletTopUpProductListContract } from "../../models/wallet/wallet-top-up.schemas.js";
import {
  WALLET_TOP_UP_PAYMENT,
  type TopUpPayment,
  type TopUpPaymentSession,
} from "../../modules/wallet/public/points.js";
import { WALLET_ENTRY_REASON } from "../../modules/wallet/public/entry-reasons.js";
import { mergeRecord } from "../../i18n/translatable.js";
import {
  NO_RECEIPT_PROVIDER_KEY,
  receiptProvider,
  receiptProviders,
  type ReceiptProvider,
  type ReceiptVerdict,
} from "../../modules/wallet/public/receipt-providers.js";
import {
  appendEntry,
  appendEntryInTx,
  findWalletById,
  getWalletSummary,
  setWalletStatus,
} from "../../repositories/wallet/wallet.repository.js";
import { lockWalletDeposit } from "../../repositories/wallet/wallet-deposit.repository.js";
import {
  ConflictError,
  BadRequestError,
  NotFoundError,
  ValidationError,
} from "../../utils/app-error.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { pageMeta } from "../../utils/pagination.js";
import { patchedValue } from "../../utils/patch.js";
import { decorated } from "../decoration/registry.js";
import { getDefaultLocale } from "../i18n/locale-settings.js";
import { loadEntityTranslations } from "../i18n/translation-store.js";
import { notify } from "../notifications/notify.js";
import { listDateContext } from "../settings/report-settings.js";
import { resolveSettingValues } from "../settings/setting-resolution.js";
import { findCurrency } from "../currency/currency.service.js";
import { assertWalletAmountFits } from "./amount-ceiling.js";
import {
  assertDepositFits,
  creditPaidDeposit,
  failWalletDeposit,
  getDepositForCustomer,
  openWalletDeposit,
} from "./wallet-deposit.service.js";
import { walletTopUpProductTranslatable } from "./wallet.translatables.js";
import { notifyWalletBalanceChange } from "./wallet-notify.js";
import { amountForReader } from "../currency/format-amount.js";

/**
 * Topping a wallet up (M80 T80.5): what it may be bought as, and how a purchase
 * made somewhere the server does not control becomes one credit.
 *
 * Two ways in. A FREE amount is paid through whoever has a payment path
 * (`wallet.topUp.payment`): the wallet has none, and refuses one when nobody
 * answers. A PRODUCT is bought at a store, and the client comes back with a
 * receipt: the product's receipt provider asks the store, and only the store's
 * word credits the wallet. A purchase credits once, whichever deposit it is
 * confirmed on and however many times it is sent.
 *
 * And a product is sold through a payment method as well, or instead
 * (M81 T81.9, D81.7): the instance takes the money itself, by a gateway or by
 * a receipt an operator approves. Its price has a currency of its own, so what
 * is paid and what is credited are two amounts: the deposit records both when
 * it is opened, the payment is for the price, and the confirmation credits
 * the credit.
 */

export const WALLET_DEPOSIT_MODE_KEY = "wallet_deposit_mode";
export const WALLET_DEPOSIT_MODES = ["free_amount", "products", "both"] as const;
export type WalletDepositMode = (typeof WALLET_DEPOSIT_MODES)[number];

/** The mode in force. A value nobody defined is the default: what an instance did before products. */
export async function getDepositMode(): Promise<WalletDepositMode> {
  const raw = (await resolveSettingValues([WALLET_DEPOSIT_MODE_KEY])).get(WALLET_DEPOSIT_MODE_KEY);
  return WALLET_DEPOSIT_MODES.find((mode) => mode === raw) ?? "free_amount";
}

/** A provider a product can be sold through: declared, and not the wallet's own empty one. */
function usableProvider(key: string): ReceiptProvider | undefined {
  return key === NO_RECEIPT_PROVIDER_KEY ? undefined : receiptProvider(key);
}

/**
 * Whether a purchase through this provider could be verified right now:
 * declared, and connected to its store where it says it has to be (T80.13).
 */
async function providerReady(key: string): Promise<boolean> {
  const provider = usableProvider(key);
  if (!provider) return false;
  if (!provider.isConfigured) return true;
  try {
    return await provider.isConfigured();
  } catch (error) {
    logger.warn({ err: error, providerKey: key }, "receipt provider could not say if it is ready");
    return false;
  }
}

const noPaymentPath: TopUpPayment = () => Promise.resolve(null);

/**
 * Whether anybody here takes a payment for a top-up (M81 T81.9). The wallet's
 * own answer is "nobody", and a point nobody wraps hands that answer back
 * itself, so this asks without opening or paying for anything. An instance
 * without the payments module answers false.
 */
function paymentPathComposed(): boolean {
  return decorated(WALLET_TOP_UP_PAYMENT, noPaymentPath) !== noPaymentPath;
}

/** The ways one product is sold, and which of them would work right now. */
interface ProductSales {
  /** The store it is sold at: both halves, or it is not sold at one. */
  store: { providerKey: string; providerProductId: string } | null;
  storeReady: boolean;
  paymentReady: boolean;
}

type SoldAs = Pick<WalletTopUpProduct, "providerKey" | "providerProductId" | "soldByPayment">;

function storeOf(product: SoldAs): ProductSales["store"] {
  return product.providerKey !== null && product.providerProductId !== null
    ? { providerKey: product.providerKey, providerProductId: product.providerProductId }
    : null;
}

async function salesOf(
  product: SoldAs,
  ready: (key: string) => Promise<boolean> = providerReady,
): Promise<ProductSales> {
  const store = storeOf(product);
  return {
    store,
    storeReady: store !== null && (await ready(store.providerKey)),
    paymentReady: product.soldByPayment && paymentPathComposed(),
  };
}

// ── The floor an operator sets under a price ─────────────────────────────────

export const WALLET_TOP_UP_MIN_PRICE_KEY = "wallet_top_up_min_price";

const CURRENCY_CODE = /^[A-Z]{3}$/;

/**
 * The lowest price a product may be given, by the currency of the price, in
 * minor units (M81 T81.9). Empty by default, and a currency it does not name
 * has no floor.
 *
 * A JSON object in a TEXT setting (`{"IRT": 50000}`). What cannot be read as
 * one sets no floor, and says so in the log: a product that could not be saved
 * because of a typing mistake in another screen would be the worse fault.
 */
export async function getTopUpPriceFloors(): Promise<ReadonlyMap<string, number>> {
  const raw = (await resolveSettingValues([WALLET_TOP_UP_MIN_PRICE_KEY])).get(
    WALLET_TOP_UP_MIN_PRICE_KEY,
  );
  const floors = new Map<string, number>();
  if (raw === null || raw === undefined || raw === "") return floors;
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    logger.warn({ setting: WALLET_TOP_UP_MIN_PRICE_KEY }, "the top-up price floor is not a map");
    return floors;
  }
  for (const [code, floor] of Object.entries(parsed)) {
    if (CURRENCY_CODE.test(code) && Number.isSafeInteger(floor) && (floor as number) > 0) {
      floors.set(code, floor as number);
    } else {
      logger.warn(
        { setting: WALLET_TOP_UP_MIN_PRICE_KEY, code },
        "a top-up price floor is unusable",
      );
    }
  }
  return floors;
}

/**
 * A currency the CALLER named exists (F-533): the credit's and the price's. An
 * unknown one is a field error, as it is on a wallet, and not a product that
 * credits a currency no wallet can hold or is priced in one nobody can pay.
 */
async function assertCurrenciesExist(fields: Record<string, string | undefined>): Promise<void> {
  for (const [field, code] of Object.entries(fields)) {
    if (code === undefined) continue;
    if (!(await findCurrency(code))) {
      throw new ValidationError(
        { [field]: "currency.not_found" },
        { messageKey: "currency.not_found", params: { code } },
      );
    }
  }
}

async function assertPriceAtFloor(priceMinor: number, priceCurrencyCode: string): Promise<void> {
  const floor = (await getTopUpPriceFloors()).get(priceCurrencyCode);
  if (floor !== undefined && priceMinor < floor) {
    throw new ValidationError(
      { priceMinor: "wallet.top_up_price_below_minimum" },
      {
        messageKey: "wallet.top_up_price_below_minimum",
        params: {
          minimum: await amountForReader(floor, priceCurrencyCode),
          currency: priceCurrencyCode,
        },
      },
    );
  }
}

// ── Products, for the panel ──────────────────────────────────────────────────

export const TOP_UP_VISIBILITIES = ["listed", "unlisted"] as const;
export type TopUpVisibility = (typeof TOP_UP_VISIBILITIES)[number];

export interface TopUpProductInput {
  key: string;
  /** Absent: the key, which is what an upgraded product is named until an operator renames it. */
  title?: string;
  description?: string | null;
  creditMinor: number;
  currencyCode: string;
  priceMinor: number;
  /** Absent: the currency of the credit, which is what a product was priced in before it could differ. */
  priceCurrencyCode?: string;
  providerKey?: string | null;
  providerProductId?: string | null;
  soldByPayment?: boolean;
  visibility?: TopUpVisibility;
  sortOrder?: number;
  enabled?: boolean;
}

export type TopUpProductPatch = Partial<Omit<TopUpProductInput, "key" | "currencyCode">>;

async function toProductDto(product: WalletTopUpProduct) {
  const sales = await salesOf(product);
  return {
    key: product.key,
    title: product.title,
    description: product.description,
    creditMinor: product.creditMinor,
    currencyCode: product.currencyCode,
    priceMinor: product.priceMinor,
    priceCurrencyCode: product.priceCurrencyCode,
    // Always a string, as M80 answered it before M81 (no release carried that
    // shape): a product not sold at a store names the provider that knows no
    // store.
    providerKey: product.providerKey ?? NO_RECEIPT_PROVIDER_KEY,
    ...(product.providerProductId !== null ? { providerProductId: product.providerProductId } : {}),
    soldByPayment: product.soldByPayment,
    visibility: product.visibility,
    sortOrder: product.sortOrder,
    enabled: product.enabled,
    // Whether a purchase of it could be verified right now. A product whose
    // provider's module was taken out, or whose store is not connected, is
    // listed in the panel and sold to nobody at that store.
    providerAvailable: sales.storeReady,
    // The same for the other way: whether anybody here takes a payment for it.
    paymentAvailable: sales.paymentReady,
    createdAt: product.createdAt.toISOString(),
    updatedAt: product.updatedAt.toISOString(),
  };
}

export type TopUpProductDto = Awaited<ReturnType<typeof toProductDto>>;

/**
 * What a product has to be before it is saved (M80 T80.5, M81 T81.9).
 *
 * A store is a provider AND its product id: one without the other names
 * nothing a client could buy. And a product may be switched on only while it
 * can be sold: by at least one way, and by one that works now. Otherwise a
 * client would be sent to pay for credit no confirmation could ever grant.
 */
async function assertSellable(product: SoldAs & { enabled: boolean }): Promise<void> {
  if ((product.providerKey === null) !== (product.providerProductId === null)) {
    const missing = product.providerKey === null ? "providerKey" : "providerProductId";
    throw new ValidationError(
      { [missing]: "wallet.top_up_store_incomplete" },
      { messageKey: "wallet.top_up_store_incomplete" },
    );
  }
  if (!product.enabled) return;
  const sales = await salesOf(product);
  if (sales.storeReady || sales.paymentReady) return;
  // Sold at a store nobody can ask: what M80 answered before M81, and still the fact.
  if (sales.store !== null) {
    throw new ValidationError(
      { providerKey: "wallet.receipt_provider_unavailable" },
      { messageKey: "wallet.receipt_provider_unavailable" },
    );
  }
  // Sold nowhere, or only by a payment nobody here takes.
  throw new ValidationError(
    { enabled: "wallet.top_up_product_unsellable" },
    { messageKey: "wallet.top_up_product_unsellable" },
  );
}

async function loadProduct(key: string): Promise<WalletTopUpProduct> {
  const product = await prisma.walletTopUpProduct.findUnique({ where: { key } });
  if (!product) throw new NotFoundError({ messageKey: "wallet.top_up_product_not_found" });
  return product;
}

export async function listTopUpProductsForAdmin(query: ListQueryInput) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = walletTopUpProductListContract.resolve(query, dateContext);
  const [rows, total] = await prisma.$transaction([
    prisma.walletTopUpProduct.findMany({ where, orderBy, skip: page.skip, take: page.take }),
    prisma.walletTopUpProduct.count({ where }),
  ]);
  return {
    products: await Promise.all(rows.map(toProductDto)),
    // What `providerKey` may be, so the form offers a list (#222).
    receiptProviders: await Promise.all(
      receiptProviders().map(async (one) => ({ ...one, ready: await providerReady(one.key) })),
    ),
    ...pageMeta(total, page),
  };
}

export async function getTopUpProductForAdmin(key: string): Promise<TopUpProductDto> {
  return toProductDto(await loadProduct(key));
}

export async function createTopUpProduct(input: TopUpProductInput): Promise<TopUpProductDto> {
  const data = {
    key: input.key,
    title: input.title ?? input.key,
    description: input.description ?? null,
    creditMinor: input.creditMinor,
    currencyCode: input.currencyCode,
    priceMinor: input.priceMinor,
    priceCurrencyCode: input.priceCurrencyCode ?? input.currencyCode,
    providerKey: input.providerKey ?? null,
    providerProductId: input.providerProductId ?? null,
    soldByPayment: input.soldByPayment ?? false,
    visibility: input.visibility ?? "listed",
    sortOrder: input.sortOrder ?? 0,
    enabled: input.enabled ?? false,
  };
  assertWalletAmountFits(data.creditMinor, "creditMinor");
  assertWalletAmountFits(data.priceMinor, "priceMinor");
  await assertCurrenciesExist({
    currencyCode: data.currencyCode,
    priceCurrencyCode: data.priceCurrencyCode,
  });
  await assertPriceAtFloor(data.priceMinor, data.priceCurrencyCode);
  await assertSellable(data);
  try {
    return toProductDto(await prisma.walletTopUpProduct.create({ data }));
  } catch (error) {
    // The insert decides, not a read before it: two creates of one key cannot both pass.
    if (isUniqueViolation(error)) {
      throw new ConflictError({ messageKey: "wallet.top_up_product_key_taken" });
    }
    throw error;
  }
}

export async function updateTopUpProduct(
  key: string,
  patch: TopUpProductPatch,
): Promise<TopUpProductDto> {
  const current = await loadProduct(key);
  // `undefined` leaves a field as it is; `null` clears one that can be empty
  // (the store's two halves and the description).
  const next = {
    providerKey: patchedValue(patch.providerKey, current.providerKey),
    providerProductId: patchedValue(patch.providerProductId, current.providerProductId),
    soldByPayment: patch.soldByPayment ?? current.soldByPayment,
    enabled: patch.enabled ?? current.enabled,
  };
  // The schema's bound, asked again for a caller with no schema in the path.
  if (patch.creditMinor !== undefined) assertWalletAmountFits(patch.creditMinor, "creditMinor");
  if (patch.priceMinor !== undefined) assertWalletAmountFits(patch.priceMinor, "priceMinor");
  await assertCurrenciesExist({ priceCurrencyCode: patch.priceCurrencyCode });
  // The floor is asked of a price that is being set, not of one that stands:
  // a floor raised later does not make every other edit of the product fail.
  if (patch.priceMinor !== undefined || patch.priceCurrencyCode !== undefined) {
    await assertPriceAtFloor(
      patch.priceMinor ?? current.priceMinor,
      patch.priceCurrencyCode ?? current.priceCurrencyCode,
    );
  }
  await assertSellable(next);
  // A deposit already opened keeps the credit, the price and the provider it
  // was opened with, so a change here reaches only what is started after it.
  return toProductDto(await prisma.walletTopUpProduct.update({ where: { key }, data: patch }));
}

// ── Products, as a client sees them ──────────────────────────────────────────

/** More products than this is a catalogue, and a catalogue is not what a top-up screen shows. */
const LISTED_PRODUCTS = 100;

/** A product's copy in the reader's language, where an operator translated it. */
async function localized(rows: WalletTopUpProduct[], locale: string | undefined) {
  if (rows.length === 0 || locale === undefined) return rows;
  const [bundle, defaultLocale] = await Promise.all([
    loadEntityTranslations(
      "walletTopUpProduct",
      rows.map((product) => product.id),
    ),
    getDefaultLocale(),
  ]);
  return rows.map((product) =>
    mergeRecord(
      product,
      bundle.get(product.id) ?? {},
      walletTopUpProductTranslatable.fields,
      locale,
      defaultLocale,
    ),
  );
}

export async function listTopUpProducts(locale?: string) {
  const mode = await getDepositMode();
  const rows =
    mode === "free_amount"
      ? []
      : await prisma.walletTopUpProduct.findMany({
          // An unlisted product is sold by its key and shown to nobody (M81 T81.9).
          where: { enabled: true, visibility: "listed" },
          orderBy: [{ sortOrder: "asc" }, { priceMinor: "asc" }, { key: "asc" }],
          take: LISTED_PRODUCTS,
        });
  // Asked once a provider, not once a product.
  const ready = new Map<string, Promise<boolean>>();
  const readyOnce = (key: string) => {
    const known = ready.get(key) ?? providerReady(key);
    ready.set(key, known);
    return known;
  };
  const products = [];
  for (const product of await localized(rows, locale)) {
    const sales = await salesOf(product, readyOnce);
    // On sale by no way that works now: not on the list.
    if (!sales.storeReady && !sales.paymentReady) continue;
    const receipt = sales.storeReady ? sales.store : null;
    products.push({
      key: product.key,
      title: product.title,
      description: product.description,
      creditMinor: product.creditMinor,
      currencyCode: product.currencyCode,
      priceMinor: product.priceMinor,
      priceCurrencyCode: product.priceCurrencyCode,
      sales: { ...(receipt ? { receipt } : {}), payment: sales.paymentReady },
      // Where M80 answered it before M81 (no release carried that shape): the
      // store, or the provider that knows none. `sales` says the same and more.
      providerKey: receipt?.providerKey ?? NO_RECEIPT_PROVIDER_KEY,
      ...(receipt ? { providerProductId: receipt.providerProductId } : {}),
    });
  }
  return { mode, products };
}

// ── Starting a top-up ────────────────────────────────────────────────────────

export interface StartTopUpInput {
  walletId: string;
  amountMinor?: number;
  productKey?: string;
  /** The payment method the buyer chose (M81 T81.9). With a product: buy it by payment, not at its store. */
  methodKey?: string;
  /** The page the buyer returns to after a gateway (#281), checked where the payment starts. */
  returnUrl?: string;
}

/** The deposit a start opened, with what the client needs for the way it is paid. */
export interface TopUpStartDeposit {
  depositId: string;
  status: string;
  /** What will be credited, in the wallet's currency. */
  amountMinor: number;
  currencyCode: string;
  /** What is paid, where that is not the credit: a product's price. */
  priceMinor?: number;
  priceCurrencyCode?: string;
  clientSecret?: string;
  publishableKey?: string;
  productKey?: string;
  providerKey?: string;
  providerProductId?: string;
  payload?: string;
}

/** What a started top-up answers: the deposit, and the payment where the instance takes one. */
export interface TopUpStart {
  deposit: TopUpStartDeposit;
  payment?: TopUpPaymentSession;
}

/** The wallet a top-up is for: the caller's own, and usable. */
async function walletForTopUp(userId: string, walletId: string) {
  const summary = await getWalletSummary(walletId);
  if (!summary || summary.wallet.ownerUserId !== userId) {
    throw new NotFoundError({ messageKey: "wallet.not_found" });
  }
  if (summary.wallet.status !== "ACTIVE") {
    throw new ValidationError({ walletId: "wallet.frozen" }, { messageKey: "wallet.frozen" });
  }
  return summary;
}

/**
 * Ask whoever takes payments to start one for a deposit the wallet opened
 * (M81 T81.9). The session is answered whole: a redirect, a card's client
 * secret, an offline method's instructions or a relayed invoice, none of them
 * dropped. A card's secret is also answered where 1.0 put it, on the deposit.
 */
async function payFor(
  userId: string,
  deposit: WalletDeposit,
  methodKey: string | null,
  returnUrl: string | null = null,
): Promise<{ payment: TopUpPaymentSession; card: Partial<TopUpStartDeposit> } | null> {
  const payment = await decorated(
    WALLET_TOP_UP_PAYMENT,
    noPaymentPath,
  )({
    userId,
    walletId: deposit.walletId,
    amountMinor: deposit.amountMinor,
    depositId: deposit.id,
    methodKey,
    returnUrl,
    priceMinor: deposit.priceMinor ?? deposit.amountMinor,
    priceCurrencyCode: deposit.priceCurrencyCode ?? deposit.currencyCode,
  });
  if (!payment) {
    // Somebody wraps the point and declined this one. Nothing will pay for
    // the deposit, so it is not left waiting.
    await failWalletDeposit(deposit.id, "CANCELLED");
    return null;
  }
  const card =
    payment.next.kind === "client_secret"
      ? { clientSecret: payment.next.clientSecret, publishableKey: payment.next.publishableKey }
      : // 1.0 always answered the two, empty where the provider had no secret.
        deposit.productId === null
        ? { clientSecret: "", publishableKey: "" }
        : {};
  return { payment, card };
}

export async function startTopUp(userId: string, input: StartTopUpInput): Promise<TopUpStart> {
  const byAmount = input.amountMinor !== undefined;
  const byProduct = input.productKey !== undefined;
  if (byAmount === byProduct) {
    throw new BadRequestError({ messageKey: "wallet.deposit_choose_one" });
  }
  const mode = await getDepositMode();
  const methodKey = input.methodKey ?? null;

  if (byAmount) {
    const amountMinor = input.amountMinor as number;
    const unavailable = () =>
      new ValidationError(
        { amountMinor: "wallet.deposit_amount_unavailable" },
        { messageKey: "wallet.deposit_amount_unavailable" },
      );
    // Refused before a deposit is opened: nobody here takes a payment.
    if (mode === "products" || !paymentPathComposed()) throw unavailable();
    const deposit = await openWalletDeposit(userId, { walletId: input.walletId, amountMinor });
    const paid = await payFor(userId, deposit, methodKey, input.returnUrl ?? null);
    if (!paid) throw unavailable();
    return {
      deposit: {
        depositId: deposit.id,
        status: deposit.status,
        amountMinor: deposit.amountMinor,
        currencyCode: deposit.currencyCode,
        ...paid.card,
      },
      payment: paid.payment,
    };
  }

  if (mode === "free_amount") {
    throw new ValidationError(
      { productKey: "wallet.deposit_products_unavailable" },
      { messageKey: "wallet.deposit_products_unavailable" },
    );
  }
  // 🔒 A frozen wallet is refused here, before a deposit or a payment is written.
  const { wallet, settledMinor } = await walletForTopUp(userId, input.walletId);
  const product = await prisma.walletTopUpProduct.findUnique({
    where: { key: input.productKey as string },
  });
  // Switched off, or sold by no way that works now (a store nobody connects, a
  // payment nobody takes): not for sale, which to a client is the same as not
  // there. An unlisted product is found by its key like any other.
  const sales = product?.enabled ? await salesOf(product) : null;
  if (!product || !sales || (!sales.storeReady && !sales.paymentReady)) {
    throw new NotFoundError({ messageKey: "wallet.top_up_product_not_found" });
  }
  // The way the buyer asked for: a method is a payment, none is the store.
  const byPayment = methodKey !== null;
  if (byPayment && !sales.paymentReady) {
    throw new ValidationError(
      { methodKey: "wallet.top_up_method_unavailable" },
      { messageKey: "wallet.top_up_method_unavailable" },
    );
  }
  if (!byPayment && !sales.storeReady) {
    throw new ValidationError(
      { methodKey: "wallet.top_up_method_required" },
      { messageKey: "wallet.top_up_method_required" },
    );
  }
  // The CREDIT is in the wallet's currency. The price need not be.
  if (product.currencyCode !== wallet.currencyCode) {
    throw new ValidationError(
      { productKey: "wallet.top_up_product_currency" },
      { messageKey: "wallet.top_up_product_currency" },
    );
  }

  // A credit the wallet could not take is refused before the buyer pays for it.
  assertDepositFits(settledMinor, product.creditMinor, "productKey");

  const store = byPayment ? null : sales.store;
  const deposit = await prisma.walletDeposit.create({
    data: {
      walletId: wallet.id,
      amountMinor: product.creditMinor,
      currencyCode: product.currencyCode,
      productId: product.id,
      // What was bought, by the name it had: a history shows the purchase as
      // it was made, whatever the product is called later (M81 T81.10).
      productKey: product.key,
      productTitle: product.title,
      // What this purchase costs, as the product says now. A price edited
      // later does not reach it (M81 T81.9).
      priceMinor: product.priceMinor,
      priceCurrencyCode: product.priceCurrencyCode,
      ...(store
        ? {
            receiptProviderKey: store.providerKey,
            // And the store's id for the product, as it is now (F-170): editing it
            // later does not strand a purchase already begun.
            providerProductId: store.providerProductId,
            // Unguessable, and the store hands it back inside the receipt: a receipt
            // bought for one deposit cannot be passed off as another person's.
            payload: randomBytes(24).toString("base64url"),
          }
        : {}),
    },
  });
  const answer: TopUpStartDeposit = {
    depositId: deposit.id,
    status: deposit.status,
    amountMinor: deposit.amountMinor,
    currencyCode: deposit.currencyCode,
    priceMinor: product.priceMinor,
    priceCurrencyCode: product.priceCurrencyCode,
    productKey: product.key,
  };
  if (store) {
    return {
      deposit: {
        ...answer,
        providerKey: store.providerKey,
        providerProductId: store.providerProductId,
        payload: deposit.payload as string,
      },
    };
  }
  const paid = await payFor(userId, deposit, methodKey, input.returnUrl ?? null);
  if (!paid) {
    throw new ValidationError(
      { methodKey: "wallet.top_up_method_unavailable" },
      { messageKey: "wallet.top_up_method_unavailable" },
    );
  }
  return { deposit: { ...answer, ...paid.card }, payment: paid.payment };
}

// ── Confirming a purchase ────────────────────────────────────────────────────

function toDepositDto(deposit: WalletDeposit) {
  return {
    depositId: deposit.id,
    status: deposit.status,
    amountMinor: deposit.amountMinor,
    currencyCode: deposit.currencyCode,
    paidAt: deposit.paidAt ? deposit.paidAt.toISOString() : null,
    entryId: deposit.creditedEntryId,
  };
}

export type TopUpDepositDto = ReturnType<typeof toDepositDto>;

/** One purchase, named the same way whichever deposit it is sent to. Never the receipt itself. */
function receiptHashOf(providerKey: string, verdict: ReceiptVerdict, receipt: string): string {
  return createHash("sha256")
    .update(`${providerKey}\u0000${verdict.purchaseId ?? receipt}`)
    .digest("hex");
}

function mismatch(): ValidationError {
  return new ValidationError(
    { receipt: "wallet.receipt_mismatch" },
    { messageKey: "wallet.receipt_mismatch" },
  );
}

/**
 * The deposit a receipt was bought for, when it is not the one being confirmed.
 *
 * A client that started twice and paid once holds a receipt carrying the first
 * deposit's payload and may confirm the second. That is the same person buying
 * the same product, so it is honoured here and the other deposit is closed.
 * Anything else carrying a foreign payload is a receipt for something else.
 */
async function siblingFor(
  deposit: WalletDeposit,
  userId: string,
  payload: string,
): Promise<WalletDeposit> {
  const other = await prisma.walletDeposit.findUnique({ where: { payload } });
  if (!other || other.productId !== deposit.productId || other.status !== "PENDING") {
    throw mismatch();
  }
  const wallet = await findWalletById(other.walletId);
  if (!wallet || wallet.ownerUserId !== userId) throw mismatch();
  return other;
}

/**
 * Confirm a top-up with the receipt the store gave the client.
 *
 * The receipt is taken to the provider and is neither stored nor logged. What
 * the store says decides: `purchased` or `consumed` credits the wallet once,
 * `refunded` closes the deposit, `unknown` leaves it PENDING for another try.
 * A confirm of a deposit already paid answers it again and credits nothing.
 */
export async function confirmTopUp(
  userId: string,
  input: { walletId: string; depositId: string; receipt: string },
): Promise<TopUpDepositDto> {
  const deposit = await getDepositForCustomer(userId, input.depositId);
  if (deposit.walletId !== input.walletId) {
    throw new NotFoundError({ messageKey: "wallet.deposit_not_found" });
  }
  if (!deposit.productId || !deposit.receiptProviderKey || !deposit.payload) {
    throw new ValidationError(
      { depositId: "wallet.deposit_not_by_receipt" },
      { messageKey: "wallet.deposit_not_by_receipt" },
    );
  }
  if (deposit.status === "PAID") return toDepositDto(deposit);
  if (deposit.status !== "PENDING") {
    throw new ConflictError({ messageKey: "wallet.deposit_closed" });
  }

  const providerKey = deposit.receiptProviderKey;
  const provider = usableProvider(providerKey);
  const product = await prisma.walletTopUpProduct.findUnique({ where: { id: deposit.productId } });
  // The store's id for the product is the one the deposit was opened with
  // (F-170). A deposit opened before that was kept reads the product as it is
  // now: a product that is no longer sold at a store has none, and a purchase of
  // it cannot be asked about.
  const storeProductId = deposit.providerProductId ?? product?.providerProductId ?? null;
  if (!provider || !product || storeProductId === null) {
    throw new ValidationError(
      { depositId: "wallet.receipt_provider_unavailable" },
      { messageKey: "wallet.receipt_provider_unavailable" },
    );
  }

  const request = {
    productId: storeProductId,
    receipt: input.receipt,
    payload: deposit.payload,
  };
  let verdict: ReceiptVerdict;
  try {
    verdict = await provider.verifyReceipt(request);
  } catch (error) {
    // A store that could not be asked has not said no. The deposit stays open.
    logger.warn({ err: error, depositId: deposit.id, providerKey }, "receipt provider failed");
    verdict = { state: "unknown" };
  }

  if (verdict.state === "unknown") return toDepositDto(deposit);
  if (verdict.state === "refunded") {
    await prisma.walletDeposit.updateMany({
      where: { id: deposit.id, status: "PENDING" },
      data: { status: "FAILED" },
    });
    throw new ValidationError(
      { receipt: "wallet.receipt_refunded" },
      { messageKey: "wallet.receipt_refunded" },
    );
  }
  if (verdict.productId != null && verdict.productId !== storeProductId) {
    throw mismatch();
  }
  const sibling =
    verdict.payload != null && verdict.payload !== deposit.payload
      ? await siblingFor(deposit, userId, verdict.payload)
      : null;

  // The purchase is claimed before anything is credited. The unique index is
  // what makes one purchase one credit: two confirms of one receipt on two
  // deposits cannot both write it.
  const receiptHash = receiptHashOf(providerKey, verdict, input.receipt);
  if (deposit.receiptHash !== receiptHash) {
    try {
      const claimed = await prisma.walletDeposit.updateMany({
        where: { id: deposit.id, status: "PENDING", receiptHash: null },
        data: { receiptHash, providerPurchaseId: verdict.purchaseId ?? null },
      });
      if (claimed.count === 0) {
        const now = await prisma.walletDeposit.findUniqueOrThrow({ where: { id: deposit.id } });
        if (now.receiptHash !== receiptHash) {
          throw new ConflictError({ messageKey: "wallet.receipt_already_used" });
        }
      }
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictError({ messageKey: "wallet.receipt_already_used" });
      }
      throw error;
    }
  }

  const paid = await creditPaidDeposit(deposit.id);

  if (sibling) {
    await prisma.walletDeposit.updateMany({
      where: { id: sibling.id, status: "PENDING" },
      data: { status: "SUPERSEDED", supersededById: deposit.id },
    });
  }
  if (provider.acknowledgeReceipt) {
    try {
      await provider.acknowledgeReceipt(request);
    } catch (error) {
      // The credit stands. A store that refunds what was not acknowledged
      // reports the refund, and that is handled where refunds are.
      logger.warn({ err: error, depositId: deposit.id, providerKey }, "receipt not acknowledged");
    }
  }
  return toDepositDto(paid ?? deposit);
}

// ── A refund the store reports later ─────────────────────────────────────────

export interface TopUpRefundReport {
  providerKey: string;
  /** The store's id for the purchase, as the provider's verdict gave it. */
  purchaseId: string;
}

/**
 * `reversed`: the credit was taken back. `frozen`: the money was already
 * spent, the wallet is frozen and an operator is told. `already`: this refund
 * was acted on before. `unknown`: no paid top-up carries that purchase.
 */
export type TopUpRefundOutcome = "reversed" | "frozen" | "already" | "unknown";

/**
 * A store took a purchase back after the wallet was credited. A provider's
 * module calls this from wherever the store tells it (a webhook, a poll).
 *
 * The credit is debited again. Where the balance no longer covers it, nothing
 * is taken below zero: the wallet is frozen and an operator is told, once.
 */
export async function reportTopUpRefund(report: TopUpRefundReport): Promise<TopUpRefundOutcome> {
  const deposit = await prisma.walletDeposit.findFirst({
    where: { receiptProviderKey: report.providerKey, providerPurchaseId: report.purchaseId },
  });
  if (!deposit) return "unknown";
  if (deposit.status === "REVERSED" || deposit.refundReportedAt) return "already";
  if (deposit.status !== "PAID") return "unknown";

  const wallet = await findWalletById(deposit.walletId);
  if (!wallet) return "unknown";
  const context = {
    depositId: deposit.id,
    walletId: deposit.walletId,
    userId: wallet.ownerUserId ?? "",
    amountMinor: String(deposit.amountMinor),
    currency: deposit.currencyCode,
    providerKey: report.providerKey,
    purchaseId: report.purchaseId,
  };

  let reversal;
  try {
    reversal = await appendEntry({
      walletId: deposit.walletId,
      direction: "DEBIT",
      amountMinor: deposit.amountMinor,
      kind: "DEPOSIT_REVERSAL",
      depositId: deposit.id,
      reason: WALLET_ENTRY_REASON.topUpRefunded,
      idempotencyKey: `deposit-reversal:${deposit.id}`,
    });
  } catch (error) {
    if (!(error instanceof ConflictError) || error.messageKey !== "wallet.insufficient_funds") {
      throw error;
    }
    // Only the first report freezes and tells: the row says it was acted on.
    const first = await prisma.walletDeposit.updateMany({
      where: { id: deposit.id, refundReportedAt: null },
      data: { refundReportedAt: new Date() },
    });
    if (first.count === 0) return "already";
    await freezeForUncoveredRefund(deposit.walletId, deposit.id, wallet.ownerUserId);
    logger.error(context, "a refunded top-up was already spent; the wallet is frozen");
    await notify("wallet.top_up_refund_uncovered", context, {
      dedupeKey: `wallet-top-up-refund:${deposit.id}`,
    });
    return "frozen";
  }

  await prisma.walletDeposit.updateMany({
    where: { id: deposit.id, status: "PAID" },
    data: {
      status: "REVERSED",
      reversedMinor: deposit.amountMinor,
      reversalEntryId: reversal.entry.id,
      refundReportedAt: new Date(),
    },
  });
  if (!reversal.created) return "already";
  await notifyWalletBalanceChange({
    entryId: reversal.entry.id,
    ownerUserId: wallet.ownerUserId,
    direction: "DEBIT",
    amountMinor: deposit.amountMinor,
    balanceMinor: reversal.balanceMinor,
    currencyCode: deposit.currencyCode,
    kind: "DEPOSIT_REVERSAL",
    reason: WALLET_ENTRY_REASON.topUpRefunded,
  });
  await notify("wallet.top_up_reversed", context, {
    dedupeKey: `wallet-top-up-reversed:${deposit.id}`,
  });
  return "reversed";
}

// ── A refund the card gateway reports (F-163) ────────────────────────────────

export interface DepositGatewayRefund {
  depositId: string;
  providerKey: string;
  /** The gateway's reference for the payment, as the operator's notice quotes it. */
  providerRef: string;
  /**
   * What the gateway has refunded of the payment IN ALL so far. A notice repeats
   * the total, not the part it adds, so a repeated or reordered notice cannot
   * count twice.
   */
  refundedMinor: number;
  /** What the payment took, in the same currency as `refundedMinor`. */
  paidMinor: number;
}

/**
 * The credit that goes back for what the gateway has refunded in all: all of it
 * once the payment is refunded whole, otherwise the same share of the credit as
 * of the payment, rounded down (a deposit may be paid in one currency and
 * credited in another, so the share is of the credit, not of the money refunded).
 */
export function creditToReverse(
  creditMinor: number,
  refundedMinor: number,
  paidMinor: number,
): number {
  if (paidMinor <= 0 || refundedMinor >= paidMinor) return creditMinor;
  if (refundedMinor <= 0) return 0;
  return Number((BigInt(creditMinor) * BigInt(refundedMinor)) / BigInt(paidMinor));
}

/**
 * The card gateway gave back money paid for a top-up (F-163). The credit is
 * debited again, as a store's refund does it ({@link reportTopUpRefund}), with
 * three differences a card has and a store has not:
 *
 *  - It can be a part. The deposit remembers how much it has taken back
 *    (`reversedMinor`) and each notice takes back the difference up to the share
 *    the gateway's running total implies, so a repeated notice takes back nothing.
 *  - The deposit's row is held while the difference is read and written, so two
 *    notices of one charge arriving together are decided in turn.
 *  - Where the balance no longer covers it nothing goes below zero: the wallet is
 *    frozen and an operator told, once, exactly as for a store.
 */
export async function reportDepositGatewayRefund(
  report: DepositGatewayRefund,
): Promise<TopUpRefundOutcome> {
  const first = await prisma.walletDeposit.findUnique({ where: { id: report.depositId } });
  if (!first) return "unknown";
  const wallet = await findWalletById(first.walletId);
  if (!wallet) return "unknown";

  type Done = {
    outcome: TopUpRefundOutcome;
    entry?: { id: string };
    balanceMinor?: number;
    debitedMinor?: number;
    whole?: boolean;
  };
  let done: Done;
  try {
    done = await prisma.$transaction(async (tx): Promise<Done> => {
      await lockWalletDeposit(report.depositId, tx);
      const deposit = await tx.walletDeposit.findUniqueOrThrow({ where: { id: report.depositId } });
      if (deposit.status === "REVERSED" || deposit.refundReportedAt) return { outcome: "already" };
      if (deposit.status !== "PAID") return { outcome: "unknown" };
      const target = creditToReverse(deposit.amountMinor, report.refundedMinor, report.paidMinor);
      const delta = target - deposit.reversedMinor;
      if (delta <= 0) return { outcome: "already" };
      const reversal = await appendEntryInTx(tx, {
        walletId: deposit.walletId,
        direction: "DEBIT",
        amountMinor: delta,
        kind: "DEPOSIT_REVERSAL",
        depositId: deposit.id,
        reason: WALLET_ENTRY_REASON.topUpRefunded,
        // The running total the entry brings the deposit to: the same notice is
        // the same key, a larger total another.
        idempotencyKey: `deposit-reversal:${deposit.id}:${target}`,
      });
      const whole = target >= deposit.amountMinor;
      await tx.walletDeposit.updateMany({
        // Under the deposit's lock, and still only from what was read.
        where: { id: deposit.id, status: "PAID", reversedMinor: deposit.reversedMinor },
        data: {
          reversedMinor: target,
          reversalEntryId: reversal.entry.id,
          ...(whole ? { status: "REVERSED", refundReportedAt: new Date() } : {}),
        },
      });
      return {
        outcome: reversal.created ? "reversed" : "already",
        entry: reversal.entry,
        balanceMinor: reversal.balanceMinor,
        debitedMinor: delta,
        whole,
      };
    });
  } catch (error) {
    if (!(error instanceof ConflictError) || error.messageKey !== "wallet.insufficient_funds") {
      throw error;
    }
    const context = {
      depositId: first.id,
      walletId: first.walletId,
      userId: wallet.ownerUserId ?? "",
      amountMinor: String(first.amountMinor),
      currency: first.currencyCode,
      providerKey: report.providerKey,
      purchaseId: report.providerRef,
    };
    // Only the first notice freezes and tells: the row says it was acted on.
    const claimed = await prisma.walletDeposit.updateMany({
      where: { id: first.id, refundReportedAt: null, status: "PAID" },
      data: { refundReportedAt: new Date() },
    });
    if (claimed.count === 0) return "already";
    await freezeForUncoveredRefund(first.walletId, first.id, wallet.ownerUserId);
    logger.error(context, "a refunded top-up was already spent; the wallet is frozen");
    await notify("wallet.top_up_refund_uncovered", context, {
      dedupeKey: `wallet-top-up-refund:${first.id}`,
    });
    return "frozen";
  }

  if (done.outcome !== "reversed" || !done.entry) return done.outcome;
  await notifyWalletBalanceChange({
    entryId: done.entry.id,
    ownerUserId: wallet.ownerUserId,
    direction: "DEBIT",
    amountMinor: done.debitedMinor ?? 0,
    balanceMinor: done.balanceMinor ?? 0,
    currencyCode: first.currencyCode,
    kind: "DEPOSIT_REVERSAL",
    reason: WALLET_ENTRY_REASON.topUpRefunded,
  });
  await notify(
    "wallet.top_up_reversed",
    {
      depositId: first.id,
      walletId: first.walletId,
      userId: wallet.ownerUserId ?? "",
      amountMinor: String(done.debitedMinor ?? 0),
      currency: first.currencyCode,
      providerKey: report.providerKey,
      purchaseId: report.providerRef,
    },
    { dedupeKey: `wallet-top-up-reversed:${first.id}:${done.entry.id}` },
  );
  return "reversed";
}

/**
 * The system's own freeze: a refunded top-up whose credit was already spent. On
 * record as an operator's is (#348), with no actor and the deposit named, so
 * whoever unfreezes the wallet can see what is still owed.
 */
async function freezeForUncoveredRefund(
  walletId: string,
  depositId: string,
  ownerUserId: string | null,
): Promise<void> {
  await setWalletStatus(walletId, "FROZEN", { depositId });
  await recordAudit(
    {
      actorId: null,
      action: AuditAction.WalletStatusChange,
      targetType: "wallet",
      targetId: walletId,
      metadata: { status: "FROZEN", ownerUserId, depositId, cause: "top_up_refund_uncovered" },
    },
    logger,
  );
}
