import type { FastifyReply, FastifyRequest } from "fastify";
import type { DeliveryType } from "../../generated/prisma/enums.js";
import {
  createShippingMethod,
  createShippingRate,
  createShippingZone,
  deleteShippingMethod,
  deleteShippingRate,
  deleteShippingZone,
  listShippingMethods,
  listShippingRates,
  listShippingZones,
  updateShippingMethod,
  updateShippingRate,
  updateShippingZone,
  getShippingAvailability,
  getShippingMethod,
  getShippingRate,
  getShippingZone,
  getShippingWindow,
  saveShippingWindow,
  deleteShippingWindow,
  listShippingSlots,
  createShippingSlot,
  updateShippingSlot,
  deleteShippingSlot,
} from "../../services/shipping/shipping-admin.service.js";
import {
  createCarrierAdmin,
  deleteCarrierAdmin,
  getCarrierForAdmin,
  listCarriersForAdmin,
  listRegisteredProviders,
  updateCarrierAdmin,
} from "../../services/shipping/carrier.service.js";
import {
  AuditAction,
  AuditTargetType,
  recordAudit,
  type AuditActionValue,
} from "../../services/audit/audit.service.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { describeShipping } from "../../services/shipping/descriptors.service.js";
import type { PageRequest } from "../../utils/pagination.js";

function audit(request: FastifyRequest, action: AuditActionValue, id: string, resource: string) {
  return recordAudit(
    {
      actorId: request.user.userId,
      action,
      targetType: AuditTargetType.Shipping,
      targetId: id,
      metadata: { resource },
    },
    request.log,
  );
}

interface ZoneBody {
  name?: string;
  countryCodes?: string[];
  regionCodes?: string[];
  postcodePatterns?: string[];
  divisionIds?: string[];
  matchesUnion?: boolean;
  sortOrder?: number;
}
interface MethodBody {
  key?: string;
  title?: string;
  courier?: string | null;
  description?: string | null;
  mediaAssetId?: string | null;
  deliveryType?: DeliveryType;
  requiresAddress?: boolean;
  requiresPickupLocation?: boolean;
  requiresSlot?: boolean;
  producesShipment?: boolean;
  chargesRate?: boolean;
  taxClassKey?: string | null;
  rules?: unknown;
  maxOffers?: number | null;
  formId?: string | null;
  enabled?: boolean;
  sortOrder?: number;
}
interface WindowBody {
  leadDays?: number;
  maxAdvanceDays?: number;
  closedWeekdays?: number[];
  holidays?: string[];
  cutoffTime?: string | null;
  timezone?: string;
}
interface SlotBody {
  label?: string | null;
  startTime?: string;
  endTime?: string;
  capacity?: number;
  enabled?: boolean;
  weekdays?: number[];
  sortOrder?: number;
}

// --- zones -----------------------------------------------------------------

export async function getZones(
  request: FastifyRequest<{ Querystring: PageRequest }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await listShippingZones(request.query));
}
export async function getZone(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await getShippingZone(request.params.id));
}
export async function postZone(
  request: FastifyRequest<{ Body: ZoneBody & { name: string } }>,
  reply: FastifyReply,
) {
  const zone = await createShippingZone(request.body);
  await audit(request, AuditAction.ShippingCreate, zone.id, "zone");
  return reply.code(201).send({ zone });
}
export async function patchZone(
  request: FastifyRequest<{ Params: { id: string }; Body: ZoneBody }>,
  reply: FastifyReply,
) {
  const zone = await updateShippingZone(request.params.id, request.body);
  await audit(request, AuditAction.ShippingUpdate, zone.id, "zone");
  return reply.code(200).send({ zone });
}
export async function deleteZoneHandler(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  await deleteShippingZone(request.params.id);
  await audit(request, AuditAction.ShippingDelete, request.params.id, "zone");
  return reply.code(204).send();
}

// --- methods ---------------------------------------------------------------

export async function getMethods(
  request: FastifyRequest<{ Querystring: PageRequest }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await listShippingMethods(request.query));
}
export async function getMethod(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await getShippingMethod(request.params.id));
}
export async function postMethod(
  request: FastifyRequest<{ Body: MethodBody & { key: string; title: string } }>,
  reply: FastifyReply,
) {
  const method = await createShippingMethod(request.body);
  await audit(request, AuditAction.ShippingCreate, method.id, "method");
  return reply.code(201).send({ method });
}
export async function patchMethod(
  request: FastifyRequest<{ Params: { id: string }; Body: MethodBody }>,
  reply: FastifyReply,
) {
  const method = await updateShippingMethod(request.params.id, request.body);
  await audit(request, AuditAction.ShippingUpdate, method.id, "method");
  return reply.code(200).send({ method });
}
export async function deleteMethodHandler(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  await deleteShippingMethod(request.params.id);
  await audit(request, AuditAction.ShippingDelete, request.params.id, "method");
  return reply.code(204).send();
}

// --- rates -----------------------------------------------------------------

export async function getRate(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await getShippingRate(request.params.id));
}
export async function getRates(
  request: FastifyRequest<{ Querystring: PageRequest & { methodId?: string; zoneId?: string } }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await listShippingRates(request.query));
}
export async function postRate(
  request: FastifyRequest<{
    Body: { methodId: string; zoneId: string; amountMinor: number; currencyCode?: string };
  }>,
  reply: FastifyReply,
) {
  const rate = await createShippingRate(request.body);
  await audit(request, AuditAction.ShippingCreate, rate.id, "rate");
  return reply.code(201).send({ rate });
}
export async function patchRate(
  request: FastifyRequest<{
    Params: { id: string };
    Body: { amountMinor: number; currencyCode?: string };
  }>,
  reply: FastifyReply,
) {
  const rate = await updateShippingRate(request.params.id, request.body);
  await audit(request, AuditAction.ShippingUpdate, rate.id, "rate");
  return reply.code(200).send({ rate });
}
export async function deleteRateHandler(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  await deleteShippingRate(request.params.id);
  await audit(request, AuditAction.ShippingDelete, request.params.id, "rate");
  return reply.code(204).send();
}

// --- delivery windows & slots (T29.22) -------------------------------------

export async function getWindow(
  request: FastifyRequest<{ Params: { methodId: string } }>,
  reply: FastifyReply,
) {
  return reply.code(200).send({ window: await getShippingWindow(request.params.methodId) });
}
export async function putWindow(
  request: FastifyRequest<{ Params: { methodId: string }; Body: WindowBody }>,
  reply: FastifyReply,
) {
  const window = await saveShippingWindow(request.params.methodId, request.body);
  await audit(request, AuditAction.ShippingUpdate, request.params.methodId, "window");
  return reply.code(200).send({ window });
}
export async function deleteWindowHandler(
  request: FastifyRequest<{ Params: { methodId: string } }>,
  reply: FastifyReply,
) {
  await deleteShippingWindow(request.params.methodId);
  await audit(request, AuditAction.ShippingDelete, request.params.methodId, "window");
  return reply.code(204).send();
}

export async function getAvailability(
  request: FastifyRequest<{ Params: { methodId: string } }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await getShippingAvailability(request.params.methodId));
}

export async function getSlots(
  request: FastifyRequest<{ Params: { methodId: string }; Querystring: PageRequest }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await listShippingSlots(request.params.methodId, request.query));
}
export async function postSlot(
  request: FastifyRequest<{
    Params: { methodId: string };
    Body: SlotBody & { startTime: string; endTime: string; capacity: number };
  }>,
  reply: FastifyReply,
) {
  const slot = await createShippingSlot(request.params.methodId, request.body);
  await audit(request, AuditAction.ShippingCreate, slot.id, "slot");
  return reply.code(201).send({ slot });
}
export async function patchSlot(
  request: FastifyRequest<{ Params: { slotId: string }; Body: SlotBody }>,
  reply: FastifyReply,
) {
  const { slot, overSubscribed } = await updateShippingSlot(request.params.slotId, request.body);
  await audit(request, AuditAction.ShippingUpdate, slot.id, "slot");
  // `overSubscribed` is present only when the change caused it (#763), so its
  // absence means "nothing to tell you" rather than "not checked".
  return reply.code(200).send(overSubscribed.length > 0 ? { slot, overSubscribed } : { slot });
}
export async function deleteSlotHandler(
  request: FastifyRequest<{ Params: { slotId: string } }>,
  reply: FastifyReply,
) {
  await deleteShippingSlot(request.params.slotId);
  await audit(request, AuditAction.ShippingDelete, request.params.slotId, "slot");
  return reply.code(204).send();
}

// --- carriers (T29.23) -----------------------------------------------------

interface CarrierBody {
  key?: string;
  name?: string;
  providerKey?: string;
  enabled?: boolean;
  settings?: Record<string, unknown>;
  /** `null` on a field REMOVES it; `""` keeps it — see `CarrierInput` (#905). */
  credentials?: Record<string, string | null>;
  sortOrder?: number;
}

export async function getCarriers(
  request: FastifyRequest<{ Querystring: PageRequest }>,
  reply: FastifyReply,
) {
  // `providers` is the registry of installed provider plugins — bounded by the
  // build, not by data, so it is never paginated alongside the carriers.
  return reply
    .code(200)
    .send({ ...(await listCarriersForAdmin(request.query)), providers: listRegisteredProviders() });
}
export async function getCarrier(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply.code(200).send({ carrier: await getCarrierForAdmin(request.params.id) });
}
export async function postCarrier(
  request: FastifyRequest<{ Body: CarrierBody & { key: string; name: string } }>,
  reply: FastifyReply,
) {
  const carrier = await createCarrierAdmin(request.body);
  await audit(request, AuditAction.ShippingCreate, carrier.id, "carrier");
  return reply.code(201).send({ carrier });
}
export async function patchCarrier(
  request: FastifyRequest<{ Params: { id: string }; Body: CarrierBody }>,
  reply: FastifyReply,
) {
  const { carrier, removedCredentialFields } = await updateCarrierAdmin(
    request.params.id,
    request.body,
  );
  await audit(request, AuditAction.ShippingUpdate, carrier.id, "carrier");
  if (removedCredentialFields.length > 0) {
    // 🔴 Its own row, beside the update's (#905). Withdrawing a secret is a
    // security event, and it is asked about on its own — "which credentials did
    // this instance stop holding, and who said so". The FIELDS are recorded and
    // never the values, which are gone by the time this runs anyway.
    await recordAudit(
      {
        actorId: request.user.userId,
        action: AuditAction.ShippingCredentialRemove,
        targetType: AuditTargetType.Shipping,
        targetId: carrier.id,
        metadata: { resource: "carrier", fields: removedCredentialFields },
      },
      request.log,
    );
  }
  return reply.code(200).send({ carrier });
}
export async function deleteCarrierHandler(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  await deleteCarrierAdmin(request.params.id);
  await audit(request, AuditAction.ShippingDelete, request.params.id, "carrier");
  return reply.code(204).send();
}

export async function getDescriptors(request: FastifyRequest, reply: FastifyReply) {
  return reply.code(200).send(describeShipping(await resolveRequestLocale(request)));
}
