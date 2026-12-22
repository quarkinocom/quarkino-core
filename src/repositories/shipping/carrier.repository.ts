import { prisma } from "../../database/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";
import type { ShipmentStatus } from "../../generated/prisma/client.js";
import { deleteIfPresent } from "../../database/claim.js";

/**
 * Carriers, shipments and tracking events (M29 T29.23). The repo stores what the
 * service hands it — credentials arrive already encrypted; the repo never
 * encrypts, decrypts, or masks (that is the service's job, one layer up).
 */

// --- carriers --------------------------------------------------------------

export async function listCarriersPage({
  skip,
  take,
  filter,
  orderBy,
}: {
  skip: number;
  take: number;
  /** The list contract's date range and sort (#544 T544.4). */
  filter?: Prisma.ShippingCarrierWhereInput;
  orderBy?: Prisma.ShippingCarrierOrderByWithRelationInput[];
}) {
  const where = filter ?? {};
  const [rows, total] = await prisma.$transaction([
    prisma.shippingCarrier.findMany({
      where,
      orderBy: orderBy ?? [{ sortOrder: "asc" }, { name: "asc" }],
      skip,
      take,
    }),
    prisma.shippingCarrier.count({ where }),
  ]);
  return { rows, total };
}
export function findCarrierById(id: string) {
  return prisma.shippingCarrier.findUnique({ where: { id } });
}
export function findCarrierByKey(key: string) {
  return prisma.shippingCarrier.findUnique({ where: { key } });
}
export function listEnabledCarriers() {
  return prisma.shippingCarrier.findMany({ where: { enabled: true } });
}

export interface CarrierWriteData {
  key?: string;
  name?: string;
  providerKey?: string;
  enabled?: boolean;
  credentials?: Prisma.InputJsonValue | null;
  settings?: Prisma.InputJsonValue;
  sortOrder?: number;
}

export function createCarrier(data: CarrierWriteData & { key: string; name: string }) {
  return prisma.shippingCarrier.create({
    data: {
      key: data.key.trim(),
      name: data.name,
      providerKey: data.providerKey ?? "manual",
      enabled: data.enabled ?? true,
      ...(data.credentials != null ? { credentials: data.credentials } : {}),
      ...(data.settings !== undefined ? { settings: data.settings } : {}),
      sortOrder: data.sortOrder ?? 0,
    },
  });
}
export function updateCarrier(id: string, data: CarrierWriteData) {
  return prisma.shippingCarrier.update({
    where: { id },
    data: {
      ...(data.key !== undefined ? { key: data.key.trim() } : {}),
      ...(data.name !== undefined ? { name: data.name } : {}),
      ...(data.providerKey !== undefined ? { providerKey: data.providerKey } : {}),
      ...(data.enabled !== undefined ? { enabled: data.enabled } : {}),
      ...(data.credentials !== undefined
        ? { credentials: data.credentials ?? Prisma.JsonNull }
        : {}),
      ...(data.settings !== undefined ? { settings: data.settings } : {}),
      ...(data.sortOrder !== undefined ? { sortOrder: data.sortOrder } : {}),
    },
  });
}
/**
 * An update whose data is built FROM the stored row (the merge of a carrier's secrets). The row is
 * locked first, so two saves of different fields queue up and each starts from what the other left;
 * with a read before the write the later one wrote the earlier one's secret away (F-484).
 * Returns null when the row is gone.
 */
export async function updateCarrierLocked<T>(
  id: string,
  build: (existing: Prisma.ShippingCarrierGetPayload<object>) => {
    data: CarrierWriteData;
    result: T;
  },
) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "shipping_carriers" WHERE "id" = ${id} FOR UPDATE`;
    const existing = await tx.shippingCarrier.findUnique({ where: { id } });
    if (!existing) return null;
    const { data, result } = build(existing);
    const carrier = await tx.shippingCarrier.update({
      where: { id },
      data: {
        ...(data.key !== undefined ? { key: data.key.trim() } : {}),
        ...(data.name !== undefined ? { name: data.name } : {}),
        ...(data.providerKey !== undefined ? { providerKey: data.providerKey } : {}),
        ...(data.enabled !== undefined ? { enabled: data.enabled } : {}),
        ...(data.credentials !== undefined
          ? { credentials: data.credentials ?? Prisma.JsonNull }
          : {}),
        ...(data.settings !== undefined ? { settings: data.settings } : {}),
        ...(data.sortOrder !== undefined ? { sortOrder: data.sortOrder } : {}),
      },
    });
    return { carrier, result };
  });
}
export function deleteCarrier(id: string): Promise<boolean> {
  return deleteIfPresent(prisma.shippingCarrier, { id });
}

// --- shipments -------------------------------------------------------------

const shipmentInclude = {
  items: true,
  events: { orderBy: { occurredAt: "desc" } },
} satisfies Prisma.ShipmentInclude;

export type ShipmentWithDetail = Prisma.ShipmentGetPayload<{ include: typeof shipmentInclude }>;

/**
 * The dedupe lookup carries the same detail a fresh create does.
 *
 * `createShipmentForOrder` returns whichever of the two it took, so without the
 * include an idempotent replay handed back a strictly poorer object than the
 * first call — no `items`, no `events` — and any caller reading `.items` got
 * `undefined` on the retry and an array on the first attempt. That is the exact
 * failure a dedupe key exists to prevent (#543).
 */
export function findShipmentByDedupeKey(dedupeKey: string) {
  return prisma.shipment.findUnique({ where: { dedupeKey }, include: shipmentInclude });
}
export function findShipmentById(id: string) {
  return prisma.shipment.findUnique({ where: { id }, include: shipmentInclude });
}
export function listShipmentsForOrder(orderId: string): Promise<ShipmentWithDetail[]> {
  return prisma.shipment.findMany({
    where: { orderId },
    include: shipmentInclude,
    orderBy: { createdAt: "asc" },
  });
}

export interface CreateShipmentData {
  orderId: string;
  carrierId?: string | null;
  carrierKey?: string | null;
  providerKey: string;
  status?: ShipmentStatus;
  trackingCode?: string | null;
  trackingUrl?: string | null;
  labelUrl?: string | null;
  costMinor?: number | null;
  currencyCode?: string | null;
  dedupeKey?: string | null;
  shippedAt?: Date | null;
  items: { orderLineId: string; quantity: number }[];
}

/**
 * Creates a shipment + its item rows in one write. When `dedupeKey` is set the
 * insert is idempotent (AC4): a second create with the same key is a P2002 the
 * caller swallows, returning the existing shipment instead of a duplicate.
 */
export function createShipment(
  data: CreateShipmentData,
  client: Prisma.TransactionClient = prisma,
) {
  return client.shipment.create({
    data: {
      orderId: data.orderId,
      carrierId: data.carrierId ?? null,
      carrierKey: data.carrierKey ?? null,
      providerKey: data.providerKey,
      ...(data.status ? { status: data.status } : {}),
      trackingCode: data.trackingCode ?? null,
      trackingUrl: data.trackingUrl ?? null,
      labelUrl: data.labelUrl ?? null,
      costMinor: data.costMinor ?? null,
      currencyCode: data.currencyCode ?? null,
      dedupeKey: data.dedupeKey ?? null,
      shippedAt: data.shippedAt ?? null,
      items: {
        create: data.items.map((i) => ({ orderLineId: i.orderLineId, quantity: i.quantity })),
      },
    },
    include: shipmentInclude,
  });
}

export function addTrackingEvents(
  shipmentId: string,
  events: {
    status: string;
    description?: string | null;
    location?: string | null;
    occurredAt: Date;
    raw?: Prisma.InputJsonValue | null;
  }[],
) {
  return prisma.trackingEvent.createMany({
    data: events.map((e) => ({
      shipmentId,
      status: e.status,
      description: e.description ?? null,
      location: e.location ?? null,
      occurredAt: e.occurredAt,
      ...(e.raw != null ? { raw: e.raw } : {}),
    })),
  });
}

export function updateShipmentStatus(
  id: string,
  status: ShipmentStatus,
  deliveredAt?: Date | null,
) {
  return prisma.shipment.update({
    where: { id },
    data: { status, ...(deliveredAt !== undefined ? { deliveredAt } : {}) },
  });
}
