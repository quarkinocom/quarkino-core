import type { Prisma, PaymentMethod } from "../../generated/prisma/client.js";
import { decryptSecret, encryptSecret } from "../../lib/crypto/secret-box.js";
import { assertNoCredentialShapedKeys } from "../../lib/crypto/plaintext-config.js";
import {
  countTransactionsForMethod,
  createPaymentMethod,
  findPaymentMethodById,
  findPaymentMethodByKey,
  renamePaymentMethod,
  listActivePaymentMethods,
  listPaymentMethodsForAdminPage,
  setPaymentMethodDeleted,
  updatePaymentMethod,
} from "../../repositories/payments/payment-method.repository.js";
import { getPaymentProvider, type PaymentProvider } from "./providers/index.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import { pageMeta } from "../../utils/pagination.js";
import { paymentMethodListContract } from "../../models/payments/payment-method.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import { listDateContext } from "../settings/report-settings.js";
import { findCurrency } from "../../repositories/currency/currency.repository.js";

/** The one provider that has no gateway: a receipt and an operator's confirmation. */
const OFFLINE_PROVIDER_KEY = "offline";

/**
 * Payment methods / "paths" (M29 T29.25) — the admin surface over the provider
 * seam, the ShippingCarrier admin's twin. A method binds a registered provider
 * to its own credentials, currencies and branding; credentials are encrypted and
 * write-only (never returned); a method with transactions behind it is
 * soft-deleted, not destroyed.
 */

// --- credential handling (encrypted, write-only, masked on read) ------------

function assertProviderRegistered(providerKey: string | undefined): void {
  if (providerKey !== undefined && !getPaymentProvider(providerKey)) {
    throw new ValidationError(
      { providerKey: "payment.provider_not_registered" },
      { messageKey: "payment.provider_unknown" },
    );
  }
}

/**
 * A method is offline exactly when its provider is the offline one (F-528):
 * "offline" with `isOffline: false` gives the payer bank details and no way to
 * prove the payment, and a gateway with `isOffline: true` offers a receipt for a
 * charge that needs none. Refused with the field named, never silently fixed.
 */
function assertOfflineMatchesProvider(providerKey: string, isOffline: boolean): void {
  if ((providerKey === OFFLINE_PROVIDER_KEY) !== isOffline) {
    throw new ValidationError(
      { isOffline: "payment.offline_provider_mismatch" },
      { messageKey: "payment.offline_provider_mismatch" },
    );
  }
}

/**
 * Upper-case, de-duplicate and check against the instance's currencies (F-529):
 * checkout compares in capitals, so "eur" hid a method with no warning.
 */
async function normaliseCurrencyCodes(codes: string[] | undefined): Promise<string[] | undefined> {
  if (codes === undefined) return undefined;
  const upper = [...new Set(codes.map((c) => c.trim().toUpperCase()))];
  for (const code of upper) {
    if (!(await findCurrency(code))) {
      throw new ValidationError(
        { currencyCodes: "currency.not_found" },
        { messageKey: "currency.not_found", params: { code } },
      );
    }
  }
  return upper;
}

/** Encrypt supplied credentials over the existing blob (omitted/empty kept). */
function mergeCredentials(
  input: Record<string, string> | undefined,
  existing: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...existing };
  for (const [field, value] of Object.entries(input ?? {})) {
    if (value === "") continue; // empty = leave as-is (the masking convention)
    merged[field] = encryptSecret(value);
  }
  return merged;
}

export interface PaymentMethodDTO {
  id: string;
  key: string;
  title: string;
  displayTitle: string | null;
  description: string | null;
  providerKey: string;
  isOffline: boolean;
  enabled: boolean;
  currencyCodes: string[];
  logoAssetId: string | null;
  settings: Record<string, unknown>;
  /** Which credential FIELDS are set — never the values. */
  credentialFields: string[];
  sortOrder: number;
  transactionCount: number;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

async function toDTO(method: PaymentMethod): Promise<PaymentMethodDTO> {
  const creds = (method.credentials ?? {}) as Record<string, unknown>;
  return {
    id: method.id,
    key: method.key,
    title: method.title,
    displayTitle: method.displayTitle,
    description: method.description,
    providerKey: method.providerKey,
    isOffline: method.isOffline,
    enabled: method.enabled,
    currencyCodes: method.currencyCodes,
    logoAssetId: method.logoAssetId,
    settings: (method.settings ?? {}) as Record<string, unknown>,
    credentialFields: Object.keys(creds),
    sortOrder: method.sortOrder,
    transactionCount: await countTransactionsForMethod(method.key),
    createdAt: method.createdAt,
    updatedAt: method.updatedAt,
    deletedAt: method.deletedAt,
  };
}

export interface PaymentMethodInput {
  key?: string;
  title?: string;
  displayTitle?: string | null;
  description?: string | null;
  providerKey?: string;
  isOffline?: boolean;
  enabled?: boolean;
  currencyCodes?: string[];
  logoAssetId?: string | null;
  settings?: Record<string, unknown>;
  /** Plaintext credentials to encrypt; a field omitted keeps its stored value. */
  credentials?: Record<string, string>;
  sortOrder?: number;
}

export async function listPaymentMethodsAdmin(
  opts: { offline?: boolean; trashed?: boolean } & ListQueryInput,
) {
  const dateContext = opts.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = paymentMethodListContract.resolve(opts, dateContext);
  const { rows, total } = await listPaymentMethodsForAdminPage(opts, {
    filter: where,
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  return { methods: await Promise.all(rows.map(toDTO)), ...pageMeta(total, page) };
}

export async function getPaymentMethodAdmin(id: string): Promise<PaymentMethodDTO> {
  const method = await findPaymentMethodById(id);
  if (!method) throw new NotFoundError({ messageKey: "payment.method_not_found" });
  return toDTO(method);
}

export async function createPaymentMethodAdmin(
  input: PaymentMethodInput & { key: string; title: string; providerKey: string },
): Promise<PaymentMethodDTO> {
  assertProviderRegistered(input.providerKey);
  assertNoCredentialShapedKeys(input.settings);
  const isOffline = input.isOffline ?? input.providerKey === OFFLINE_PROVIDER_KEY;
  assertOfflineMatchesProvider(input.providerKey, isOffline);
  const currencyCodes = (await normaliseCurrencyCodes(input.currencyCodes)) ?? [];
  if (await findPaymentMethodByKey(input.key.trim())) {
    throw new ConflictError({ messageKey: "payment.method_key_exists" });
  }
  const data: Prisma.PaymentMethodCreateInput = {
    key: input.key.trim(),
    title: input.title,
    providerKey: input.providerKey,
    displayTitle: input.displayTitle ?? null,
    description: input.description ?? null,
    isOffline,
    enabled: input.enabled ?? true,
    currencyCodes,
    logoAssetId: input.logoAssetId ?? null,
    credentials: mergeCredentials(input.credentials, {}) as Prisma.InputJsonValue,
    ...(input.settings !== undefined ? { settings: input.settings as Prisma.InputJsonValue } : {}),
    ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
  };
  try {
    return await toDTO(await createPaymentMethod(data));
  } catch (error) {
    if (isUniqueViolation(error))
      throw new ConflictError({ messageKey: "payment.method_key_exists" });
    throw error;
  }
}

export async function updatePaymentMethodAdmin(
  id: string,
  input: PaymentMethodInput,
): Promise<PaymentMethodDTO> {
  const existing = await findPaymentMethodById(id);
  if (!existing) throw new NotFoundError({ messageKey: "payment.method_not_found" });
  assertProviderRegistered(input.providerKey);
  assertNoCredentialShapedKeys(input.settings);
  if (input.providerKey !== undefined || input.isOffline !== undefined) {
    assertOfflineMatchesProvider(
      input.providerKey ?? existing.providerKey,
      input.isOffline ?? existing.isOffline,
    );
  }
  const currencyCodes = await normaliseCurrencyCodes(input.currencyCodes);
  const data: Prisma.PaymentMethodUpdateInput = {
    ...(input.key !== undefined ? { key: input.key.trim() } : {}),
    ...(input.title !== undefined ? { title: input.title } : {}),
    ...(input.displayTitle !== undefined ? { displayTitle: input.displayTitle } : {}),
    ...(input.description !== undefined ? { description: input.description } : {}),
    ...(input.providerKey !== undefined ? { providerKey: input.providerKey } : {}),
    ...(input.isOffline !== undefined ? { isOffline: input.isOffline } : {}),
    ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
    ...(currencyCodes !== undefined ? { currencyCodes } : {}),
    ...(input.logoAssetId !== undefined ? { logoAssetId: input.logoAssetId } : {}),
    ...(input.settings !== undefined ? { settings: input.settings as Prisma.InputJsonValue } : {}),
    ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
    ...(input.credentials !== undefined
      ? {
          credentials: mergeCredentials(
            input.credentials,
            (existing.credentials ?? {}) as Record<string, unknown>,
          ) as Prisma.InputJsonValue,
        }
      : {}),
  };
  try {
    const key = input.key?.trim();
    return await toDTO(
      key !== undefined && key !== existing.key
        ? await renamePaymentMethod(id, existing.key, { ...data, key })
        : await updatePaymentMethod(id, data),
    );
  } catch (error) {
    if (isUniqueViolation(error))
      throw new ConflictError({ messageKey: "payment.method_key_exists" });
    throw error;
  }
}

export async function trashPaymentMethodAdmin(id: string): Promise<PaymentMethodDTO> {
  if (!(await findPaymentMethodById(id)))
    throw new NotFoundError({ messageKey: "payment.method_not_found" });
  return toDTO(await setPaymentMethodDeleted(id, true));
}

export async function restorePaymentMethodAdmin(id: string): Promise<PaymentMethodDTO> {
  if (!(await findPaymentMethodById(id)))
    throw new NotFoundError({ messageKey: "payment.method_not_found" });
  return toDTO(await setPaymentMethodDeleted(id, false));
}

// --- checkout: which methods may a customer pay an order with ---------------

export interface CheckoutPaymentMethod {
  id: string;
  key: string;
  title: string;
  displayTitle: string | null;
  providerKey: string;
  isOffline: boolean;
  logoAssetId: string | null;
}

/**
 * The enabled methods a checkout may offer for an order in `currencyCode`: not
 * trashed, provider still registered, and either currency-agnostic or listing
 * that currency. Decrypted credentials never leave this layer.
 */
export async function listCheckoutPaymentMethods(
  currencyCode: string,
): Promise<CheckoutPaymentMethod[]> {
  const methods = await listActivePaymentMethods();
  return methods
    .filter((m) => isMethodConfigured(m, getPaymentProvider(m.providerKey)))
    .filter((m) => m.currencyCodes.length === 0 || m.currencyCodes.includes(currencyCode))
    .map((m) => ({
      id: m.id,
      key: m.key,
      title: m.title,
      displayTitle: m.displayTitle,
      providerKey: m.providerKey,
      isOffline: m.isOffline,
      logoAssetId: m.logoAssetId,
    }));
}

/**
 * Whether a method holds everything its provider declares as required (#157):
 * a registered provider, a stored value for each required credential and a
 * non-empty one for each required setting. A gateway whose merchant id was
 * never entered is not offered to a payer, who would otherwise choose it and
 * meet "not configured" at the bank's door. Read without decrypting anything:
 * a credential's presence is the stored field.
 */
export function isMethodConfigured(
  method: Pick<PaymentMethod, "credentials" | "settings">,
  provider: PaymentProvider | undefined,
): boolean {
  if (!provider) return false;
  const credentials = (method.credentials ?? {}) as Record<string, unknown>;
  const settings = (method.settings ?? {}) as Record<string, unknown>;
  const held = (value: unknown) =>
    typeof value === "string" ? value.trim() !== "" : value !== undefined && value !== null;
  return (
    (provider.credentialFields ?? []).every((f) => !f.required || held(credentials[f.key])) &&
    (provider.settingFields ?? []).every((f) => !f.required || held(settings[f.key]))
  );
}

/** Decrypt a method's stored credentials for provider use (never exposed). */
export function decryptMethodCredentials(method: PaymentMethod): Record<string, string> {
  const out: Record<string, string> = {};
  const stored = (method.credentials ?? {}) as Record<string, unknown>;
  for (const [field, blob] of Object.entries(stored)) {
    if (typeof blob === "string") {
      try {
        out[field] = decryptSecret(blob);
      } catch {
        // A credential that can't be decrypted (rotated key) is simply absent.
      }
    }
  }
  return out;
}
