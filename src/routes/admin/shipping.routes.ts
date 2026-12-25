import type { FastifyInstance } from "fastify";
import { instanceRead, instanceWrite } from "../../plugins/instance-guard.js";
import {
  deleteMethodHandler,
  deleteRateHandler,
  deleteZoneHandler,
  getMethod,
  getMethods,
  getRate,
  getRates,
  getZone,
  getZones,
  patchMethod,
  patchRate,
  patchZone,
  postMethod,
  postRate,
  postZone,
  getWindow,
  putWindow,
  deleteWindowHandler,
  getAvailability,
  getSlots,
  postSlot,
  patchSlot,
  deleteSlotHandler,
  getCarriers,
  getDescriptors,
  getCarrier,
  postCarrier,
  patchCarrier,
  deleteCarrierHandler,
} from "../../controllers/shipping/admin-shipping.controller.js";
import {
  createMethodBodySchema,
  createRateBodySchema,
  createZoneBodySchema,
  idParamsSchema,
  methodDetailResponseSchema,
  shippingDescriptorsResponseSchema,
  methodListResponseSchema,
  methodResponseSchema,
  rateListResponseSchema,
  rateResponseSchema,
  updateMethodBodySchema,
  updateRateBodySchema,
  updateZoneBodySchema,
  zoneDetailResponseSchema,
  zoneListResponseSchema,
  zoneResponseSchema,
  methodIdParamsSchema,
  slotIdParamsSchema,
  windowBodySchema,
  windowResponseSchema,
  createSlotBodySchema,
  updateSlotBodySchema,
  slotResponseSchema,
  slotUpdateResponseSchema,
  availabilityResponseSchema,
  slotListResponseSchema,
  createCarrierBodySchema,
  updateCarrierBodySchema,
  carrierResponseSchema,
  carrierListResponseSchema,
} from "../../models/shipping/shipping.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { PageRequest } from "../../utils/pagination.js";
import type { DeliveryType } from "../../generated/prisma/enums.js";
import {
  shippingCarrierListQuerySchema,
  shippingMethodListQuerySchema,
  shippingRateListQuerySchema,
  shippingSlotListQuerySchema,
  shippingZoneListQuerySchema,
} from "../../models/shipping/shipping.schemas.js";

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
  weekdays?: number[];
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
  sortOrder?: number;
}
interface CarrierBody {
  key?: string;
  name?: string;
  providerKey?: string;
  enabled?: boolean;
  settings?: Record<string, unknown>;
  credentials?: Record<string, string>;
  sortOrder?: number;
}
type Id = { id: string };
type MethodId = { methodId: string };
type SlotId = { slotId: string };

/**
 * Admin shipping management — zones, methods, and per-(method,zone) rates. Every
 * route is admin-guarded; a duplicate (method, zone) rate → 409; a negative
 * price is rejected by the schema (400). All mutations are audited.
 */
export default function adminShippingRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_list = fastify.requirePermission("shipping.list", "shipping.list");
  const can_create = instanceWrite(fastify, "shipping.create", "shipping.create");
  const can_edit = instanceWrite(fastify, "shipping.edit", "shipping.edit");
  const can_destroy = instanceWrite(fastify, "shipping.destroy", "shipping.destroy");
  const can_view = fastify.requirePermission("shipping.view", "shipping.view");

  const tag = "admin-shipping";
  const sec = [{ cookieAuth: [] }];

  // zones
  fastify.get<{ Querystring: PageRequest }>(
    "/zones",
    {
      onRequest: can_list,
      schema: {
        tags: [tag],
        summary: "List shipping zones (paginated)",
        operationId: "listShippingZones",
        security: sec,
        querystring: shippingZoneListQuerySchema,
        response: { 200: zoneListResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    getZones,
  );
  fastify.post<{ Body: ZoneBody & { name: string } }>(
    "/zones",
    {
      onRequest: can_create,
      schema: {
        tags: [tag],
        summary: "Create a shipping zone",
        operationId: "createShippingZone",
        security: sec,
        body: createZoneBodySchema,
        response: {
          201: zoneResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          // A zone with no dimension at all to match a destination on (#852).
          // The `key` is another zone's (#222).
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postZone,
  );
  fastify.get<{ Params: Id }>(
    "/zones/:id",
    {
      onRequest: can_view,
      schema: {
        tags: [tag],
        summary: "One shipping zone",
        operationId: "getShippingZone",
        "x-stability": "experimental",
        description:
          "`uses.rates` is how many rates are deleted with the zone, for a confirmation to say.",
        security: sec,
        params: idParamsSchema,
        response: { 200: zoneDetailResponseSchema, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    getZone,
  );
  fastify.patch<{ Params: Id; Body: ZoneBody }>(
    "/zones/:id",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Update a shipping zone",
        operationId: "updateShippingZone",
        security: sec,
        params: idParamsSchema,
        body: updateZoneBodySchema,
        response: {
          200: zoneResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          // A patch that would leave the zone with nothing to match on (#852).
          422: errorRef,
        },
      },
    },
    patchZone,
  );
  fastify.delete<{ Params: Id }>(
    "/zones/:id",
    {
      onRequest: can_destroy,
      schema: {
        tags: [tag],
        summary: "Delete a shipping zone",
        operationId: "deleteShippingZone",
        security: sec,
        params: idParamsSchema,
        response: { 204: { type: "null" }, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    deleteZoneHandler,
  );

  // methods
  fastify.get<{ Querystring: PageRequest }>(
    "/methods",
    {
      onRequest: can_list,
      schema: {
        tags: [tag],
        summary: "List shipping methods (paginated)",
        operationId: "listShippingMethods",
        security: sec,
        querystring: shippingMethodListQuerySchema,
        response: { 200: methodListResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    getMethods,
  );
  fastify.post<{ Body: MethodBody & { key: string; title: string } }>(
    "/methods",
    {
      onRequest: can_create,
      schema: {
        tags: [tag],
        summary: "Create a shipping method",
        operationId: "createShippingMethod",
        security: sec,
        body: createMethodBodySchema,
        response: {
          201: methodResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postMethod,
  );
  fastify.get<{ Params: Id }>(
    "/methods/:id",
    {
      onRequest: can_view,
      schema: {
        tags: [tag],
        summary: "One shipping method",
        operationId: "getShippingMethod",
        "x-stability": "experimental",
        description:
          "`uses` says what deleting the method takes with it: its rates and its delivery slots, " +
          "and the deliveries still to come, for which the deletion is refused.",
        security: sec,
        params: idParamsSchema,
        response: { 200: methodDetailResponseSchema, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    getMethod,
  );
  fastify.patch<{ Params: Id; Body: MethodBody }>(
    "/methods/:id",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Update a shipping method",
        operationId: "updateShippingMethod",
        security: sec,
        params: idParamsSchema,
        body: updateMethodBodySchema,
        response: {
          200: methodResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    patchMethod,
  );
  fastify.delete<{ Params: Id }>(
    "/methods/:id",
    {
      onRequest: can_destroy,
      schema: {
        tags: [tag],
        summary: "Delete a shipping method",
        operationId: "deleteShippingMethod",
        security: sec,
        params: idParamsSchema,
        response: {
          204: { type: "null" },
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    deleteMethodHandler,
  );

  // rates
  fastify.get<{ Querystring: PageRequest & { methodId?: string; zoneId?: string } }>(
    "/rates",
    {
      onRequest: can_list,
      schema: {
        tags: [tag],
        summary: "List shipping rates (paginated)",
        operationId: "listShippingRates",
        security: sec,
        querystring: shippingRateListQuerySchema,
        response: { 200: rateListResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    getRates,
  );
  fastify.post<{
    Body: { methodId: string; zoneId: string; amountMinor: number; currencyCode?: string };
  }>(
    "/rates",
    {
      onRequest: can_create,
      schema: {
        tags: [tag],
        summary: "Create a rate for a (method, zone)",
        operationId: "createShippingRate",
        security: sec,
        body: createRateBodySchema,
        response: {
          201: rateResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          // A currency that is not the shop's, is inactive, or has no exchange
          // rate to the default (#851). DECLARED, because #914 is the standing
          // complaint that these method writes answer statuses the published
          // spec does not mention.
          422: errorRef,
        },
      },
    },
    postRate,
  );
  fastify.get<{ Params: Id }>(
    "/rates/:id",
    {
      onRequest: can_view,
      schema: {
        tags: [tag],
        summary: "One shipping rate",
        operationId: "getShippingRate",
        "x-stability": "experimental",
        description:
          "The fee of one method in one zone, with whether its currency can still be quoted.",
        security: sec,
        params: idParamsSchema,
        response: { 200: rateResponseSchema, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    getRate,
  );
  fastify.patch<{ Params: Id; Body: { amountMinor: number; currencyCode?: string } }>(
    "/rates/:id",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Update a rate's price",
        operationId: "updateShippingRate",
        security: sec,
        params: idParamsSchema,
        body: updateRateBodySchema,
        response: {
          200: rateResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    patchRate,
  );
  fastify.delete<{ Params: Id }>(
    "/rates/:id",
    {
      onRequest: can_destroy,
      schema: {
        tags: [tag],
        summary: "Delete a rate",
        operationId: "deleteShippingRate",
        security: sec,
        params: idParamsSchema,
        response: { 204: { type: "null" }, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    deleteRateHandler,
  );

  // delivery window (T29.22) — one config per method
  fastify.get<{ Params: MethodId }>(
    "/methods/:methodId/window",
    {
      onRequest: can_view,
      schema: {
        tags: [tag],
        summary: "Get a method's delivery-window config",
        operationId: "getShippingMethodWindow",
        security: sec,
        params: methodIdParamsSchema,
        response: { 200: windowResponseSchema, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    getWindow,
  );
  fastify.put<{ Params: MethodId; Body: WindowBody }>(
    "/methods/:methodId/window",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Create or replace a method's delivery-window config",
        operationId: "setShippingMethodWindow",
        security: sec,
        params: methodIdParamsSchema,
        body: windowBodySchema,
        response: {
          200: windowResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    putWindow,
  );
  fastify.delete<{ Params: MethodId }>(
    "/methods/:methodId/window",
    {
      onRequest: can_destroy,
      schema: {
        tags: [tag],
        summary: "Remove a method's delivery-window config",
        operationId: "deleteShippingMethodWindow",
        security: sec,
        params: methodIdParamsSchema,
        response: { 204: { type: "null" }, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    deleteWindowHandler,
  );

  // the operator's calendar: configuration AND consumption (#764)
  fastify.get<{ Params: MethodId }>(
    "/methods/:methodId/availability",
    {
      onRequest: can_view,
      schema: {
        tags: [tag],
        summary: "What a method's next bookable days look like",
        operationId: "getShippingMethodAvailability",
        description:
          "Every bookable date in the method's own window, with each slot's capacity, live " +
          "bookings and what is left. The range is the window config — lead days, cut-off, closed " +
          "weekdays, holidays and maxAdvanceDays — so it cannot be asked to enumerate a year. " +
          "Disabled slots are included, because an operator needs to see the band they switched " +
          "off. `remaining` is not clamped: a negative value is an over-subscribed date.",
        security: sec,
        params: methodIdParamsSchema,
        response: {
          200: availabilityResponseSchema,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getAvailability,
  );

  // delivery slots (T29.22)
  fastify.get<{ Params: MethodId; Querystring: PageRequest }>(
    "/methods/:methodId/slots",
    {
      onRequest: can_view,
      schema: {
        tags: [tag],
        summary: "List a method's delivery slots (paginated)",
        operationId: "listShippingMethodSlots",
        security: sec,
        params: methodIdParamsSchema,
        querystring: shippingSlotListQuerySchema,
        response: {
          200: slotListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getSlots,
  );
  fastify.post<{
    Params: MethodId;
    Body: SlotBody & { startTime: string; endTime: string; capacity: number };
  }>(
    "/methods/:methodId/slots",
    {
      onRequest: can_create,
      schema: {
        tags: [tag],
        summary: "Add a delivery slot to a method",
        operationId: "addShippingMethodSlot",
        security: sec,
        params: methodIdParamsSchema,
        body: createSlotBodySchema,
        response: {
          201: slotResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    postSlot,
  );
  fastify.patch<{ Params: SlotId; Body: SlotBody }>(
    "/slots/:slotId",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Update a delivery slot",
        operationId: "updateShippingSlot",
        security: sec,
        params: slotIdParamsSchema,
        body: updateSlotBodySchema,
        response: {
          200: slotUpdateResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    patchSlot,
  );
  fastify.delete<{ Params: SlotId }>(
    "/slots/:slotId",
    {
      onRequest: can_destroy,
      schema: {
        tags: [tag],
        summary: "Delete a delivery slot",
        operationId: "deleteShippingSlot",
        description:
          "Refused with 409 while an order is booked on it for today or later. Switch the slot off " +
          "to stop new bookings.",
        security: sec,
        params: slotIdParamsSchema,
        response: {
          204: { type: "null" },
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    deleteSlotHandler,
  );

  fastify.get(
    "/descriptors",
    {
      onRequest: can_view,
      schema: {
        tags: [tag],
        summary: "The rule types and carrier providers a shipping form is built from",
        operationId: "getShippingDescriptors",
        "x-stability": "experimental",
        description:
          "Every rule type a method's `rules` may name, with the keys of its `config`, and every " +
          "carrier provider, with the credentials it asks for, labelled in the request's language. " +
          "Read from the registries, so a module's rule or provider is listed when it is on.",
        security: sec,
        response: { 200: shippingDescriptorsResponseSchema, 401: errorRef, 403: errorRef },
      },
    },
    getDescriptors,
  );

  // carriers (T29.23) — credentials write-only, masked on read
  // The account the instance holds with each carrier, so not an organisation's to read.
  const carriers_list = instanceRead(fastify, "shipping.list", "GET /admin/shipping/carriers");
  const carriers_view = instanceRead(fastify, "shipping.view", "GET /admin/shipping/carriers/:id");
  fastify.get<{ Querystring: PageRequest }>(
    "/carriers",
    {
      onRequest: carriers_list,
      schema: {
        tags: [tag],
        summary: "List shipping carriers (paginated) + registered providers",
        operationId: "listShippingCarriers",
        security: sec,
        querystring: shippingCarrierListQuerySchema,
        response: { 200: carrierListResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    getCarriers,
  );
  fastify.get<{ Params: Id }>(
    "/carriers/:id",
    {
      onRequest: carriers_view,
      schema: {
        tags: [tag],
        summary: "Get a shipping carrier (credentials masked)",
        operationId: "getShippingCarrier",
        security: sec,
        params: idParamsSchema,
        response: { 200: carrierResponseSchema, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    getCarrier,
  );
  fastify.post<{ Body: CarrierBody & { key: string; name: string } }>(
    "/carriers",
    {
      onRequest: can_create,
      schema: {
        tags: [tag],
        summary: "Create a shipping carrier",
        operationId: "createShippingCarrier",
        security: sec,
        body: createCarrierBodySchema,
        response: {
          201: carrierResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postCarrier,
  );
  fastify.patch<{ Params: Id; Body: CarrierBody }>(
    "/carriers/:id",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Update a shipping carrier",
        operationId: "updateShippingCarrier",
        security: sec,
        params: idParamsSchema,
        body: updateCarrierBodySchema,
        response: {
          200: carrierResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    patchCarrier,
  );
  fastify.delete<{ Params: Id }>(
    "/carriers/:id",
    {
      onRequest: can_destroy,
      schema: {
        tags: [tag],
        summary: "Delete a carrier (its shipments are kept)",
        operationId: "deleteShippingCarrier",
        security: sec,
        params: idParamsSchema,
        response: { 204: { type: "null" }, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    deleteCarrierHandler,
  );
}
