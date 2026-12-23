import type { Prisma, ShippingCarrier } from "../../generated/prisma/client.js";
import { decryptSecret, encryptSecret } from "../../lib/crypto/secret-box.js";
import { assertNoCredentialShapedKeys } from "../../lib/crypto/plaintext-config.js";
import { logger } from "../../lib/logger.js";
import {
  addTrackingEvents,
  createCarrier,
  createShipment,
  deleteCarrier,
  findCarrierById,
  findCarrierByKey,
  findShipmentByDedupeKey,
  listCarriersPage,
  listShipmentsForOrder,
  updateCarrierLocked,
  type CreateShipmentData,
} from "../../repositories/shipping/carrier.repository.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import { getShippingProvider, listShippingProviderKeys } from "./carriers/registry.js";
import type {
  CarrierQuote,
  CarrierQuoteRequest,
  CarrierShipmentRequest,
  ResolvedCarrier,
} from "./carriers/types.js";
import { pageMeta } from "../../utils/pagination.js";
import { shippingCarrierListContract } from "../../models/shipping/shipping.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import { isRecordNotFound } from "../../database/record-not-found.js";
import { listDateContext } from "../settings/report-settings.js";

// --- resolution ------------------------------------------------------------

/**
 * Loads an enabled carrier by key and decrypts its credentials for use (T29.23).
 * Returns null — never throws — when the carrier is missing, disabled, or its
 * provider is not registered: a "missing configuration" is a reason to be
 * unavailable, not a crash (the session's standing rule).
 */
export async function resolveCarrier(key: string): Promise<ResolvedCarrier | null> {
  const carrier = await findCarrierByKey(key);
  if (!carrier || !carrier.enabled) return null;
  if (!getShippingProvider(carrier.providerKey)) return null;

  const credentials: Record<string, string> = {};
  const stored = (carrier.credentials ?? {}) as Record<string, unknown>;
  for (const [field, blob] of Object.entries(stored)) {
    if (typeof blob !== "string") continue;
    try {
      credentials[field] = decryptSecret(blob);
    } catch {
      // A credential we cannot decrypt (key rotated, tampered) is dropped, never
      // logged. The provider decides whether it can work without it.
    }
  }
  return {
    id: carrier.id,
    key: carrier.key,
    name: carrier.name,
    providerKey: carrier.providerKey,
    credentials,
    settings: (carrier.settings ?? {}) as Record<string, unknown>,
  };
}

/**
 * Live quotes from a carrier for a destination (T29.23). Null means the carrier
 * is unavailable — no such carrier, disabled, no provider, or the provider threw
 * — which the offers layer turns into `carrier_unavailable` rather than a 500
 * (AC2). Never rejects.
 */
export async function quoteFromCarrier(
  carrierKey: string,
  request: CarrierQuoteRequest,
): Promise<CarrierQuote[] | null> {
  const carrier = await resolveCarrier(carrierKey);
  if (!carrier) return null;
  const provider = getShippingProvider(carrier.providerKey);
  if (!provider) return null;
  try {
    return await provider.quote(carrier, request);
  } catch (error) {
    logger.warn({ carrierKey, err: (error as Error).message }, "carrier quote failed");
    return null;
  }
}

// --- shipments -------------------------------------------------------------

export interface CreateShipmentForOrderInput {
  orderId: string;
  carrierKey: string;
  serviceKey?: string | null;
  trackingCode?: string | null;
  lineIds: string[];
  to: CarrierShipmentRequest["to"];
  dedupeKey?: string | null;
  tx?: Prisma.TransactionClient;
}

/**
 * Creates a shipment for an order through its carrier's provider (T29.23). The
 * provider books it (the `manual` provider just records the tracking code); the
 * result is persisted as a `Shipment` + its `ShipmentItem`s. Idempotent when a
 * `dedupeKey` is given: a duplicate insert is swallowed and the existing
 * shipment returned, so re-running the transition creates exactly one (AC4).
 * A carrier that will not resolve falls back to the built-in `manual` provider,
 * so the effect never fails an order for want of a configured carrier.
 */
export async function createShipmentForOrder(input: CreateShipmentForOrderInput) {
  if (input.dedupeKey) {
    const existing = await findShipmentByDedupeKey(input.dedupeKey);
    if (existing) return existing;
  }

  const carrier = await resolveCarrier(input.carrierKey);
  const providerKey = carrier?.providerKey ?? "manual";
  const provider = getShippingProvider(providerKey) ?? getShippingProvider("manual")!;

  const request: CarrierShipmentRequest = {
    serviceKey: input.serviceKey ?? null,
    trackingCode: input.trackingCode ?? null,
    to: input.to,
    parcels: [{ weightGrams: 0 }],
  };
  const result = await provider.createShipment(
    carrier ?? {
      id: "",
      key: input.carrierKey,
      name: input.carrierKey,
      providerKey,
      credentials: {},
      settings: {},
    },
    request,
  );

  const data: CreateShipmentData = {
    orderId: input.orderId,
    carrierId: carrier?.id ?? null,
    carrierKey: input.carrierKey,
    providerKey,
    status:
      result.status === "in_transit"
        ? "IN_TRANSIT"
        : result.status === "delivered"
          ? "DELIVERED"
          : result.status === "cancelled"
            ? "CANCELLED"
            : result.status === "label_purchased"
              ? "LABEL_PURCHASED"
              : "PENDING",
    trackingCode: result.trackingCode,
    trackingUrl: result.trackingUrl,
    labelUrl: result.labelUrl,
    costMinor: result.costMinor,
    currencyCode: result.currencyCode,
    dedupeKey: input.dedupeKey ?? null,
    shippedAt: result.trackingCode ? new Date() : null,
    items: input.lineIds.map((orderLineId) => ({ orderLineId, quantity: 1 })),
  };

  try {
    return await createShipment(data, input.tx);
  } catch (error) {
    // Lost an idempotency race — the other writer's shipment is the winner.
    if (isUniqueViolation(error) && input.dedupeKey) {
      const existing = await findShipmentByDedupeKey(input.dedupeKey);
      if (existing) return existing;
    }
    throw error;
  }
}

/**
 * Pulls fresh tracking for every shipment on an order that has a live provider
 * (T29.23) and appends any new events. Runs in the workflow's POST phase, so a
 * provider failure is logged and swallowed — it must never roll a transition
 * back (AC6). Returns how many events were recorded.
 */
export async function fetchTrackingForOrder(orderId: string): Promise<number> {
  const shipments = await listShipmentsForOrder(orderId);
  let recorded = 0;
  for (const shipment of shipments) {
    if (!shipment.trackingCode || !shipment.carrierKey) continue;
    const carrier = await resolveCarrier(shipment.carrierKey);
    if (!carrier) continue;
    const provider = getShippingProvider(carrier.providerKey);
    if (!provider) continue;
    try {
      const events = await provider.track(carrier, shipment.trackingCode);
      if (events.length === 0) continue;
      await addTrackingEvents(
        shipment.id,
        events.map((e) => ({
          status: e.status,
          description: e.description,
          location: e.location,
          occurredAt: e.occurredAt,
          ...(e.raw !== undefined ? { raw: e.raw as Prisma.InputJsonValue } : {}),
        })),
      );
      recorded += events.length;
    } catch (error) {
      logger.warn(
        { orderId, shipmentId: shipment.id, err: (error as Error).message },
        "carrier tracking fetch failed",
      );
    }
  }
  return recorded;
}

export { listShipmentsForOrder };

// --- admin CRUD (credentials write-only, masked on read) -------------------

export interface CarrierDTO {
  id: string;
  key: string;
  name: string;
  providerKey: string;
  enabled: boolean;
  settings: Record<string, unknown>;
  /** Which credential FIELDS are set — never the values (AC7). */
  credentialFields: string[];
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
}

function toCarrierDTO(carrier: ShippingCarrier): CarrierDTO {
  const creds = (carrier.credentials ?? {}) as Record<string, unknown>;
  return {
    id: carrier.id,
    key: carrier.key,
    name: carrier.name,
    providerKey: carrier.providerKey,
    enabled: carrier.enabled,
    settings: (carrier.settings ?? {}) as Record<string, unknown>,
    credentialFields: Object.keys(creds),
    sortOrder: carrier.sortOrder,
    createdAt: carrier.createdAt,
    updatedAt: carrier.updatedAt,
  };
}

export interface CarrierInput {
  key?: string;
  name?: string;
  providerKey?: string;
  enabled?: boolean;
  settings?: Record<string, unknown>;
  /**
   * Plaintext credentials to encrypt. Three spellings, and they differ by one
   * character each, so each says what it does (#905):
   *
   * - **omitted** — the stored value is kept.
   * - **`""`** — the stored value is kept. This is the MASKING convention: the
   *   panel renders a set credential as an empty box and sends it back
   *   untouched, so an empty string cannot mean "clear" without every
   *   unedited form clearing every secret it displayed.
   * - **`null`** — the field is REMOVED: its name leaves `credentialFields`
   *   and the ciphertext leaves the row.
   */
  credentials?: Record<string, string | null>;
  sortOrder?: number;
}

function assertProviderRegistered(providerKey: string | undefined): void {
  if (providerKey !== undefined && !getShippingProvider(providerKey)) {
    throw new ValidationError(
      { providerKey: "shipping.carrier_provider_unknown" },
      { messageKey: "shipping.carrier_provider_unknown" },
    );
  }
}

/**
 * A carrier's `settings` against what its provider declares (#145).
 *
 * Only where the provider declares `configFields`: one that declares nothing
 * keeps its open object, as before. A declaration is an allow-list (a typo in a
 * key is a refusal, not a setting nothing reads), and each value is checked at
 * the bounds and the format the descriptor publishes. Reasons are the shared
 * `validation.*` keys, by `settings.<name>`, and quote no value.
 */
export function assertSettingsFit(
  providerKey: string | undefined,
  settings: Record<string, unknown> | undefined,
  stored?: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (settings === undefined || providerKey === undefined) return settings;
  const fields = getShippingProvider(providerKey)?.configFields;
  if (!fields) return settings;
  const errors: Record<string, string> = {};
  const declared = new Map(fields.map((field) => [field.name, field]));
  // A key the carrier already held when its provider declared nothing (#172):
  // a form sends back what it read, so refusing it would refuse every save of
  // that carrier. Nothing reads an undeclared key, so the save lets it go. A key
  // the carrier never held is still a typo and still refused.
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(settings)) {
    if (declared.has(key)) kept[key] = value;
    else if (stored === undefined || !Object.hasOwn(stored, key)) {
      errors[`settings.${key}`] = "validation.additionalProperties";
    }
  }
  for (const field of fields) {
    const at = `settings.${field.name}`;
    const value = settings[field.name];
    if (value === undefined || value === null || value === "") {
      if (field.required) errors[at] = "validation.required";
      continue;
    }
    if (field.type === "number") {
      if (typeof value !== "number" || !Number.isFinite(value)) errors[at] = "validation.invalid";
      else if (
        (field.min !== undefined && value < field.min) ||
        (field.max !== undefined && value > field.max)
      )
        errors[at] = "validation.invalid";
    } else if (field.type === "boolean") {
      if (typeof value !== "boolean") errors[at] = "validation.invalid";
    } else if (typeof value !== "string") {
      errors[at] = "validation.invalid";
    } else if (field.pattern && !field.pattern.test(value)) {
      errors[at] = "validation.pattern";
    } else if (field.options && !field.options.includes(value)) {
      errors[at] = "validation.invalid";
    }
  }
  if (Object.keys(errors).length > 0) {
    throw new ValidationError(errors, { messageKey: "validation.failed" });
  }
  return kept;
}

/**
 * Encrypts supplied credentials over the existing blob, and applies removals.
 *
 * 🔴 **A secret written by mistake could not be taken back (#905).** This only
 * ever added or overwrote: the empty string is documented as *leave as-is*, so
 * the obvious guess did the OPPOSITE of what a person expects, and `null` was
 * refused by the schema. A credential is write-only, so the operator could not
 * even read what was there to correct it — the only signal is the field NAME.
 * "Which secrets does this instance still hold" had no answer anybody could act
 * on, and a white-labelled product gets asked.
 *
 * `null` removes, which is the spelling every other nullable column in this API
 * uses (§6.8). The empty-string convention is untouched and stays documented
 * beside it, because the two differ by one character and each has to say what it
 * does.
 *
 * Returns the removed field NAMES so the caller can audit them. It never
 * returns a value, and neither does the audit row.
 */
function mergeCredentials(
  input: Record<string, string | null> | undefined,
  existing: Record<string, unknown>,
): { credentials: Record<string, unknown>; removed: string[] } {
  const merged: Record<string, unknown> = { ...existing };
  const removed: string[] = [];
  for (const [field, value] of Object.entries(input ?? {})) {
    if (value === null) {
      // Removing a field that was never set is not an error — it is the state
      // the caller asked for, and answering 404 would make a panel that sends
      // its whole form fail on a box the operator never filled in (AC5).
      if (field in merged) removed.push(field);
      delete merged[field];
      continue;
    }
    if (value === "") continue; // empty = leave as-is (the masking convention)
    merged[field] = encryptSecret(value);
  }
  return { credentials: merged, removed };
}

export async function listCarriersForAdmin(query: ListQueryInput = {}) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = shippingCarrierListContract.resolve(query, dateContext);
  const { rows, total } = await listCarriersPage({
    filter: where,
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  return { carriers: rows.map(toCarrierDTO), ...pageMeta(total, page) };
}

export async function getCarrierForAdmin(id: string): Promise<CarrierDTO> {
  const carrier = await findCarrierById(id);
  if (!carrier) throw new NotFoundError({ messageKey: "shipping.carrier_not_found" });
  return toCarrierDTO(carrier);
}

export async function createCarrierAdmin(
  input: CarrierInput & { key: string; name: string },
): Promise<CarrierDTO> {
  assertProviderRegistered(input.providerKey);
  assertNoCredentialShapedKeys(input.settings);
  assertSettingsFit(input.providerKey ?? "manual", input.settings);
  if (await findCarrierByKey(input.key.trim())) {
    throw new ConflictError({ messageKey: "shipping.carrier_key_exists" });
  }
  // A create has nothing to remove from, so a `null` here simply never lands —
  // and the field it names is absent, which is what the caller asked for.
  const { credentials } = mergeCredentials(input.credentials, {});
  try {
    const carrier = await createCarrier({
      key: input.key,
      name: input.name,
      ...(input.providerKey !== undefined ? { providerKey: input.providerKey } : {}),
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      credentials: credentials as Prisma.InputJsonValue,
      ...(input.settings !== undefined
        ? { settings: input.settings as Prisma.InputJsonValue }
        : {}),
      ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
    });
    return toCarrierDTO(carrier);
  } catch (error) {
    if (isUniqueViolation(error))
      throw new ConflictError({ messageKey: "shipping.carrier_key_exists" });
    throw error;
  }
}

/**
 * The result of a carrier update: the DTO, plus which credential fields were
 * WITHDRAWN by it (#905).
 *
 * The removal is a security event and is audited as one, and the actor is known
 * to the controller rather than here — so the names travel out rather than the
 * audit travelling in. Names only: a value never leaves this module.
 */
export interface CarrierUpdateResult {
  carrier: CarrierDTO;
  removedCredentialFields: string[];
}

export async function updateCarrierAdmin(
  id: string,
  input: CarrierInput,
): Promise<CarrierUpdateResult> {
  assertProviderRegistered(input.providerKey);
  assertNoCredentialShapedKeys(input.settings);
  try {
    // The row is locked while the secrets are merged: two saves of different fields used to read the
    // same stored value and the later write took the earlier one back (F-484).
    const saved = await updateCarrierLocked(id, (existing) => {
      // The provider the carrier will have, which is the stored one unless this write moves it.
      const settings = assertSettingsFit(
        input.providerKey ?? existing.providerKey,
        input.settings,
        (existing.settings ?? {}) as Record<string, unknown>,
      );
      const { credentials, removed } = mergeCredentials(
        input.credentials,
        (existing.credentials ?? {}) as Record<string, unknown>,
      );
      return {
        result: removed,
        data: {
          ...(input.key !== undefined ? { key: input.key } : {}),
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.providerKey !== undefined ? { providerKey: input.providerKey } : {}),
          ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
          ...(input.credentials !== undefined
            ? { credentials: credentials as Prisma.InputJsonValue }
            : {}),
          ...(settings !== undefined ? { settings: settings as Prisma.InputJsonValue } : {}),
          ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
        },
      };
    });
    if (!saved) throw new NotFoundError({ messageKey: "shipping.carrier_not_found" });
    return { carrier: toCarrierDTO(saved.carrier), removedCredentialFields: saved.result };
  } catch (error) {
    if (isRecordNotFound(error))
      throw new NotFoundError({ messageKey: "shipping.carrier_not_found" });
    if (isUniqueViolation(error))
      throw new ConflictError({ messageKey: "shipping.carrier_key_exists" });
    throw error;
  }
}

export async function deleteCarrierAdmin(id: string): Promise<void> {
  // One statement (#842). Shipments keep their snapshotted carrier key; the FK
  // is SET NULL (AC9).
  if (!(await deleteCarrier(id))) {
    throw new NotFoundError({ messageKey: "shipping.carrier_not_found" });
  }
}

export function listRegisteredProviders(): string[] {
  return listShippingProviderKeys();
}
