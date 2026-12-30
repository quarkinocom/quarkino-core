import type { FastifyInstance } from "fastify";
import { instanceWrite } from "../../plugins/instance-guard.js";
import {
  deleteTaxClass,
  deleteTaxRate,
  deleteTaxZone,
  getTaxClass,
  getTaxClasses,
  getTaxRate,
  getTaxZone,
  getTaxRates,
  getTaxResolution,
  getTaxZones,
  patchTaxClass,
  patchTaxRate,
  patchTaxZone,
  postTaxClass,
  postTaxRate,
  postTaxZone,
} from "../../controllers/commerce/admin-tax.controller.js";
import {
  createTaxClassBodySchema,
  createTaxRateBodySchema,
  createTaxZoneBodySchema,
  taxClassListResponseSchema,
  taxClassSchema,
  taxRateSchema,
  taxZoneSchema,
  taxIdParamsSchema,
  taxRateListResponseSchema,
  taxRateQuerySchema,
  taxResolveQuerySchema,
  taxResolveResponseSchema,
  taxWriteAckSchema,
  taxZoneListResponseSchema,
  updateTaxClassBodySchema,
  updateTaxRateBodySchema,
  updateTaxZoneBodySchema,
} from "../../models/commerce/tax.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { SupplyKind } from "../../services/commerce/tax/place-of-supply.js";
import type { PageRequest } from "../../utils/pagination.js";
import {
  taxClassListQuerySchema,
  taxZoneListQuerySchema,
} from "../../models/commerce/tax.schemas.js";

/**
 * Tax classes, zones and effective-dated rates (M29 T29.6), `settings:manage`.
 *
 * Writes are refused rather than allowed to create ambiguity: two active rates
 * for the same (class, zone) with overlapping date windows would make the tax on
 * an order depend on query order, so an overlap is a 409 naming the other rate.
 * `GET /resolve` answers "which rate would apply here, and why" using exactly
 * the resolution the money paths use.
 */
export default function adminTaxRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_list = fastify.requirePermission("tax.list", "tax.list");
  const can_create = fastify.requirePermission("tax.create", "tax.create");
  const can_edit = fastify.requirePermission("tax.edit", "tax.edit");
  // The zones, and every removal, answer for themselves in the service.
  const shared_create = instanceWrite(fastify, "tax.create", "tax.create");
  const shared_edit = instanceWrite(fastify, "tax.edit", "tax.edit");

  const tag = "admin-tax";
  const sec = [{ cookieAuth: [] }];
  type Id = { id: string };
  // Split by what a route can produce (#1095): the file-level map was spread
  // onto every route, so each list advertised a 409 and a 422 a read cannot
  // answer, and the zone edit — which refuses nothing but a missing id — both.
  const reads = { 401: errorRef, 403: errorRef, 404: errorRef };
  const writes = { ...reads, 409: errorRef, 422: errorRef };

  fastify.get<{ Querystring: PageRequest }>(
    "/classes",
    {
      onRequest: can_list,
      schema: {
        tags: [tag],
        summary: "List tax classes (paginated)",
        operationId: "listTaxClasses",
        security: sec,
        querystring: taxClassListQuerySchema,
        response: { 200: taxClassListResponseSchema, 400: errorRef, ...reads },
      },
    },
    getTaxClasses,
  );

  fastify.get<{ Params: Id }>(
    "/classes/:id",
    {
      onRequest: can_list,
      schema: {
        tags: [tag],
        summary: "One tax class",
        operationId: "getTaxClass",
        security: sec,
        params: taxIdParamsSchema,
        response: { 200: taxClassSchema, 400: errorRef, ...reads },
      },
    },
    getTaxClass,
  );

  fastify.post<{ Body: { key: string; name: string } }>(
    "/classes",
    {
      onRequest: shared_create,
      schema: {
        tags: [tag],
        summary: "Create a tax class",
        operationId: "createTaxClass",
        security: sec,
        body: createTaxClassBodySchema,
        response: { 201: taxWriteAckSchema, 400: errorRef, ...writes },
      },
    },
    postTaxClass,
  );

  fastify.patch<{ Params: Id; Body: Record<string, unknown> }>(
    "/classes/:id",
    {
      onRequest: shared_edit,
      schema: {
        tags: [tag],
        summary: "Update a tax class",
        operationId: "updateTaxClass",
        security: sec,
        params: taxIdParamsSchema,
        body: updateTaxClassBodySchema,
        response: { 200: taxWriteAckSchema, 400: errorRef, ...reads, 409: errorRef },
      },
    },
    patchTaxClass,
  );

  fastify.delete<{ Params: Id }>(
    "/classes/:id",
    {
      onRequest: can_edit,
      schema: {
        "x-stability": "experimental",
        tags: [tag],
        summary: "Delete a tax class nothing names",
        operationId: "deleteTaxClass",
        "x-instance-only": "all_orgs",
        description:
          "Refused with 409 while a rate, a shipping method, a product (one in the trash too) or a content type's sale config names the class (the message " +
          "says which, and how many), and for the default class, and with 403 to an operator acting in another organisation. " +
          "Retire a class that is named with `PATCH` and `isActive: false`: it stays where it is and is refused to what does not have it yet.",
        security: sec,
        params: taxIdParamsSchema,
        response: { 204: { type: "null" }, 400: errorRef, ...reads, 409: errorRef },
      },
    },
    deleteTaxClass,
  );

  fastify.get<{ Querystring: PageRequest }>(
    "/zones",
    {
      onRequest: can_list,
      schema: {
        tags: [tag],
        summary: "List tax zones (paginated)",
        operationId: "listTaxZones",
        security: sec,
        querystring: taxZoneListQuerySchema,
        response: { 200: taxZoneListResponseSchema, 400: errorRef, ...reads },
      },
    },
    getTaxZones,
  );

  fastify.get<{ Params: Id }>(
    "/zones/:id",
    {
      onRequest: can_list,
      schema: {
        tags: [tag],
        summary: "One tax zone",
        operationId: "getTaxZone",
        security: sec,
        params: taxIdParamsSchema,
        response: { 200: taxZoneSchema, 400: errorRef, ...reads },
      },
    },
    getTaxZone,
  );

  fastify.delete<{ Params: Id }>(
    "/zones/:id",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Delete a tax zone no rate names",
        operationId: "deleteTaxZone",
        "x-instance-only": "all_orgs",
        description:
          "Refused with 409 while any rate names the zone, and for the default zone, and with 403 to an operator acting in another organisation. A " +
          "rate goes by `DELETE /admin/tax/rates/{id}`; an order keeps what it was taxed under either way.",
        security: sec,
        params: taxIdParamsSchema,
        response: { 204: { type: "null" }, 400: errorRef, ...reads, 409: errorRef },
      },
    },
    deleteTaxZone,
  );

  fastify.post<{ Body: { key: string; name: string } }>(
    "/zones",
    {
      onRequest: can_create,
      schema: {
        tags: [tag],
        summary: "Create a tax zone",
        operationId: "createTaxZone",
        "x-instance-only": "all_orgs",
        description:
          "A zone may narrow by country, region or postcode prefix; the most specific match wins.",
        security: sec,
        body: createTaxZoneBodySchema,
        response: { 201: taxWriteAckSchema, 400: errorRef, ...writes },
      },
    },
    postTaxZone,
  );

  fastify.patch<{ Params: Id; Body: Record<string, unknown> }>(
    "/zones/:id",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Update a tax zone",
        operationId: "updateTaxZone",
        "x-instance-only": "all_orgs",
        security: sec,
        params: taxIdParamsSchema,
        body: updateTaxZoneBodySchema,
        response: { 200: taxWriteAckSchema, 400: errorRef, ...reads, 409: errorRef },
      },
    },
    patchTaxZone,
  );

  fastify.get<{ Querystring: { classKey?: string; zoneKey?: string } & PageRequest }>(
    "/rates",
    {
      onRequest: can_list,
      schema: {
        tags: [tag],
        summary: "List tax rates (with their effective percentage)",
        operationId: "listTaxRates",
        security: sec,
        querystring: taxRateQuerySchema,
        response: { 200: taxRateListResponseSchema, 400: errorRef, ...reads, 422: errorRef },
      },
    },
    getTaxRates,
  );

  fastify.get<{ Params: Id }>(
    "/rates/:id",
    {
      onRequest: can_list,
      schema: {
        tags: [tag],
        summary: "One tax rate",
        operationId: "getTaxRate",
        security: sec,
        params: taxIdParamsSchema,
        response: { 200: taxRateSchema, 400: errorRef, ...reads },
      },
    },
    getTaxRate,
  );

  fastify.post<{ Body: { taxClassKey: string; taxZoneKey: string; name: string } }>(
    "/rates",
    {
      onRequest: shared_create,
      schema: {
        tags: [tag],
        summary: "Create an effective-dated tax rate",
        operationId: "createTaxRate",
        description:
          "Refused with 409 when another active rate for the same class and zone covers an " +
          "overlapping period — one moment must have exactly one answer.",
        security: sec,
        body: createTaxRateBodySchema,
        response: { 201: taxWriteAckSchema, 400: errorRef, ...writes },
      },
    },
    postTaxRate,
  );

  fastify.patch<{ Params: Id; Body: Record<string, unknown> }>(
    "/rates/:id",
    {
      onRequest: shared_edit,
      schema: {
        tags: [tag],
        summary: "Update a tax rate",
        operationId: "updateTaxRate",
        security: sec,
        params: taxIdParamsSchema,
        body: updateTaxRateBodySchema,
        response: { 200: taxWriteAckSchema, 400: errorRef, ...writes },
      },
    },
    patchTaxRate,
  );

  fastify.delete<{ Params: Id }>(
    "/rates/:id",
    {
      onRequest: can_edit,
      schema: {
        "x-stability": "experimental",
        tags: [tag],
        summary: "Delete a tax rate",
        operationId: "deleteTaxRate",
        "x-instance-only": "all_orgs",
        description:
          "For a rate made by mistake, and before deleting its zone. Orders keep the rules they " +
          "were taxed under. A sale made after it finds the zone's other rates, or none: to change " +
          "a rate from a date on, end this one with `validTo` and add the next. Refused with 403 " +
          "to an operator acting in another organisation.",
        security: sec,
        params: taxIdParamsSchema,
        response: { 204: { type: "null" }, 400: errorRef, ...reads },
      },
    },
    deleteTaxRate,
  );

  fastify.get<{
    Querystring: {
      classKey?: string;
      country?: string;
      region?: string;
      postcode?: string;
      at?: string;
      userId?: string;
      supplyKind?: SupplyKind;
      typeKey?: string;
    };
  }>(
    "/resolve",
    {
      onRequest: can_list,
      schema: {
        tags: [tag],
        summary: "What the engine would charge here, and why",
        operationId: "resolveTax",
        description:
          "Runs the checkout tax engine itself (`resolveTaxContext`) and reports its answer: " +
          "the rate, the treatment that may zero it, and the place of supply it was resolved " +
          "at. Name a `userId` to see the treatment that customer actually gets — an " +
          "intra-EU B2B sale to a confirmed VAT id, an export, or an in-date exemption " +
          "certificate all charge nothing while `rate` still shows the destination's rate. " +
          "An operator of one organisation names its own people; anybody else is 404 " +
          "`user.not_found`. " +
          "`supplyKind=DIGITAL` is taxed where the customer is, which is why `place` can " +
          "differ from the address asked about.",
        security: sec,
        querystring: taxResolveQuerySchema,
        response: { 200: taxResolveResponseSchema, 400: errorRef, ...reads },
      },
    },
    getTaxResolution,
  );
}
