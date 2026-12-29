import { resolveRequestLocale } from "../../i18n/request-locale.js";
import type { UnitMovementQuery } from "../../services/inventory/unit-movements.service.js";
import {
  unitMovementListResponseSchema,
  unitMovementQuerySchema,
} from "../../models/inventory/stocktake.schemas.js";
import type { FastifyInstance } from "fastify";
import { instanceWrite } from "../../plugins/instance-guard.js";
import { adminAccess } from "../../services/authz/admin-access.js";
import { permissionGranted } from "../../services/authz/catalog.js";
import {
  createStockReasonForAdmin,
  deleteStockReasonForAdmin,
  listMovementKinds,
  listStockReasonsForAdmin,
  updateStockReasonForAdmin,
  type StockReasonBody,
} from "../../services/inventory/reason-admin.service.js";
import { lookupSerialForAdmin } from "../../services/inventory/verification.js";
import { warrantyForSerial } from "../../services/inventory/warranty.service.js";
import {
  getProductUnits,
  patchProductUnit,
  patchProductUnitThresholds,
  getProductUnitMovements,
  postProductUnitMovement,
  postStockTransfer,
  getProductUnitLocations,
  getStockLocations,
  patchStockLocation,
  postStockLocation,
  postProductUnitRetire,
  postProductVariant,
  getProductOptionImages,
  putProductOptionImages,
} from "../../controllers/admin/admin-product-unit.controller.js";
import type { StockTransferBody } from "../../services/inventory/stock-transfer.service.js";
import type { ThresholdsBody } from "../../services/inventory/unit-admin.service.js";
import type { StockAdjustBody } from "../../services/inventory/stock-adjust.service.js";
import type { UnitPatchBody, VariantBody } from "../../services/inventory/variant-admin.service.js";
import type { OptionMediaBody } from "../../services/inventory/option-media.service.js";
import {
  createStockReasonBodySchema,
  serialLookupResponseSchema,
  adminWarrantyResponseSchema,
  serialParamsSchema,
  movementKindListResponseSchema,
  createStockLocationBodySchema,
  stockLocationListQuerySchema,
  stockLocationListResponseSchema,
  stockLocationResponseSchema,
  updateStockLocationBodySchema,
  stockReasonIdParamsSchema,
  stockReasonListQuerySchema,
  stockReasonListResponseSchema,
  stockReasonResponseSchema,
  updateStockReasonBodySchema,
  adminUnitListResponseSchema,
  adminUnitResponseSchema,
  productUnitIdParamsSchema,
  productUnitsParamsSchema,
  unitThresholdsBodySchema,
  stockTransferBodySchema,
  stockTransferResponseSchema,
  createVariantBodySchema,
  patchUnitBodySchema,
  retireUnitBodySchema,
  stockAdjustBodySchema,
  optionImagesResponseSchema,
  unitLocationListResponseSchema,
  setOptionImagesBodySchema,
} from "../../models/inventory/inventory.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import { AuditAction, AuditTargetType, recordAudit } from "../../services/audit/audit.service.js";

/**
 * The stock vocabulary an operator manages (M38 T38.3a).
 *
 * Kinds are READ-ONLY here and reasons are writable, which is the milestone's
 * central distinction made visible in the API: an unbounded kind vocabulary
 * makes "how much did we write off this quarter" unanswerable, while "damaged"
 * and "lost" must be distinguishable without a deploy.
 *
 * Everything is gated on `inventory.config` rather than `settings.manage`: the
 * reason list is what every movement is filed under, and letting anyone who may
 * edit a setting rewrite it would put the shape of every stock report in the
 * wrong hands.
 */
export default function adminInventoryRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);

  const tag = "admin-inventory";
  const sec = [{ cookieAuth: [] }];
  const errors = { 401: errorRef, 403: errorRef, 404: errorRef, 409: errorRef, 422: errorRef };
  const config = fastify.requirePermission("inventory.config", "admin/inventory/reasons");
  // The words a movement is filed under are the instance's; the stock is not.
  const reasons = instanceWrite(fastify, "inventory.config", "admin/inventory/reasons");
  const read = fastify.requirePermission("inventory.view", "admin/inventory/kinds");

  fastify.get(
    "/kinds",
    {
      onRequest: read,
      schema: {
        tags: [tag],
        summary: "List the stock-movement kinds",
        operationId: "listMovementKinds",
        description:
          "The six kinds are code, not data: an unbounded kind vocabulary makes reporting " +
          "meaningless. Each declares the direction its quantity must take.",
        security: sec,
        response: { 200: movementKindListResponseSchema, ...errors },
      },
    },
    async (request, reply) =>
      reply.code(200).send({ kinds: listMovementKinds(await resolveRequestLocale(request)) }),
  );

  fastify.get<{ Querystring: { includeRetired?: boolean } }>(
    "/locations",
    {
      onRequest: [fastify.authenticateAdmin, read],
      schema: {
        tags: [tag],
        summary: "List the stock locations",
        operationId: "listStockLocations",
        "x-stability": "experimental",
        description:
          "The locations of the operator's organisations, the default first: what " +
          "`POST /admin/inventory/transfers` takes as `fromLocationId` and `toLocationId`. A " +
          "location of another organisation is not listed, as a transfer refuses it, and neither " +
          "is a retired one unless `includeRetired` asks.",
        security: sec,
        querystring: stockLocationListQuerySchema,
        response: {
          200: stockLocationListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    getStockLocations,
  );

  fastify.post<{ Body: { key: string; name: string } }>(
    "/locations",
    {
      onRequest: config,
      schema: {
        tags: [tag],
        summary: "Add a stock location",
        operationId: "createStockLocation",
        "x-stability": "experimental",
        description:
          "A place to keep stock, in the organisation the operator acts in: what a transfer moves " +
          "into and an import names by `key`, which is chosen once. It is never the default one, " +
          "which the install gives. 409 `inventory.location_key_taken` for a key the organisation " +
          "has, a retired location's included.",
        security: sec,
        body: createStockLocationBodySchema,
        response: {
          201: stockLocationResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          409: errorRef,
        },
      },
    },
    postStockLocation,
  );

  fastify.patch<{ Params: { id: string }; Body: { name?: string; retired?: boolean } }>(
    "/locations/:id",
    {
      onRequest: config,
      schema: {
        tags: [tag],
        summary: "Rename a stock location, retire it or bring it back",
        operationId: "updateStockLocation",
        "x-stability": "experimental",
        description:
          "`retired: true` takes it out of the list, and nothing is moved into it; the movements " +
          "that name it keep saying where stock was, so it is not deleted. 409 for the default " +
          "one (`inventory.location_is_the_default`), one that still holds stock " +
          "(`inventory.location_holds_stock`, with how many units in `details.units`) and one " +
          "being counted (`inventory.location_being_counted`). `retired: false` brings it back.",
        security: sec,
        params: productUnitIdParamsSchema,
        body: updateStockLocationBodySchema,
        response: {
          200: stockLocationResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    patchStockLocation,
  );

  fastify.get<{ Querystring: { kind?: string; includeInactive?: boolean } }>(
    "/reasons",
    {
      onRequest: read,
      schema: {
        tags: [tag],
        summary: "List stock-movement reasons",
        operationId: "listStockReasons",
        description: "Active reasons by default; `includeInactive` shows retired ones too.",
        security: sec,
        querystring: stockReasonListQuerySchema,
        response: { 200: stockReasonListResponseSchema, 400: errorRef, ...errors },
      },
    },
    async (request, reply) =>
      reply
        .code(200)
        .send(await listStockReasonsForAdmin(request.query, await resolveRequestLocale(request))),
  );

  fastify.get<{ Params: { serial: string } }>(
    "/items/:serial",
    {
      onRequest: read,
      schema: {
        tags: [tag],
        summary: "Look one physical piece up by its serial",
        operationId: "getInventoryItemBySerial",
        description:
          "Everything the instance knows about it and which orders it appears on. What it cost " +
          "is included only for a caller holding `inventory_cost.view`. When several " +
          "organisations in the caller's reach hold the serial, the acting organisation's piece " +
          "is answered, and without one it is 409. Distinct from the PUBLIC verification endpoint, which discloses only " +
          "what an operator has opted into — the two are separate functions on purpose, " +
          "because one function with a `full` flag is one wrong argument away from publishing " +
          "a margin.",
        security: sec,
        params: serialParamsSchema,
        response: { 200: serialLookupResponseSchema, 400: errorRef, ...errors },
      },
    },
    async (request, reply) =>
      reply.code(200).send({
        item: await lookupSerialForAdmin(
          request.params.serial,
          adminAccess(request.adminUser!, "inventory.view"),
          { mayReadCost: permissionGranted(request.adminUser!.grants, "inventory_cost.view") },
        ),
      }),
  );

  fastify.get<{ Params: { serial: string } }>(
    "/items/:serial/warranty",
    {
      onRequest: read,
      schema: {
        tags: [tag],
        summary: "The warranty registered on one piece",
        operationId: "getInventoryItemWarranty",
        description:
          "Who registered the piece's warranty, against which order, and the period it covers. " +
          "The piece is found as `GET /admin/inventory/items/{serial}` finds it, inside the " +
          "caller's reach; a piece with no registration is 404 `inventory.warranty_not_found`, " +
          "and a serial outside the caller's reach is 404 as well.",
        security: sec,
        params: serialParamsSchema,
        response: { 200: adminWarrantyResponseSchema, 400: errorRef, ...errors },
      },
    },
    async (request, reply) =>
      reply.code(200).send({
        warranty: await warrantyForSerial(
          request.params.serial,
          adminAccess(request.adminUser!, "inventory.view"),
        ),
      }),
  );

  fastify.post<{ Body: StockReasonBody }>(
    "/reasons",
    {
      onRequest: reasons,
      schema: {
        tags: [tag],
        summary: "Create a stock-movement reason",
        operationId: "createStockReason",
        description: "A reason belongs to exactly one kind, and using it under another is refused.",
        security: sec,
        body: createStockReasonBodySchema,
        response: { 201: stockReasonResponseSchema, 400: errorRef, ...errors },
      },
    },
    async (request, reply) => {
      const reason = await createStockReasonForAdmin(
        request.body,
        await resolveRequestLocale(request),
      );
      await audit(request, reason.id, { key: reason.key, kind: reason.kind });
      return reply.code(201).send({ reason });
    },
  );

  fastify.patch<{ Params: { id: string }; Body: Record<string, unknown> }>(
    "/reasons/:id",
    {
      onRequest: reasons,
      schema: {
        tags: [tag],
        summary: "Rename or reorder a stock-movement reason",
        operationId: "updateStockReason",
        description:
          "The kind and the key are fixed once written — movements are already filed under " +
          "them, and re-filing them retrospectively is a rewrite of history, not an edit.",
        security: sec,
        params: stockReasonIdParamsSchema,
        body: updateStockReasonBodySchema,
        response: { 200: stockReasonResponseSchema, 400: errorRef, ...errors },
      },
    },
    async (request, reply) => {
      const reason = await updateStockReasonForAdmin(
        request.params.id,
        request.body,
        await resolveRequestLocale(request),
      );
      await audit(request, reason.id, { key: reason.key });
      return reply.code(200).send({ reason });
    },
  );

  fastify.delete<{ Params: { id: string } }>(
    "/reasons/:id",
    {
      onRequest: reasons,
      schema: {
        tags: [tag],
        summary: "Delete an unused stock-movement reason",
        operationId: "deleteStockReason",
        description:
          "Refused with 409 while any movement gives this reason, and always for the ones a " +
          "write path names in code. Deactivate it instead — the movements that cite it have " +
          "to keep explaining themselves.",
        security: sec,
        params: stockReasonIdParamsSchema,
        response: { 204: { type: "null" }, 400: errorRef, ...errors },
      },
    },
    async (request, reply) => {
      await deleteStockReasonForAdmin(request.params.id);
      await audit(request, request.params.id, { deleted: true });
      return reply.code(204).send();
    },
  );

  async function audit(
    request: { user: { userId: string }; log: Parameters<typeof recordAudit>[1] },
    targetId: string,
    metadata: Record<string, string | number | boolean>,
  ) {
    await recordAudit(
      {
        actorId: request.user.userId,
        action: AuditAction.StockReasonWrite,
        targetType: AuditTargetType.StockReason,
        targetId,
        metadata,
      },
      request.log,
    );
  }

  // --- a product's units and their stock thresholds (#1280) -----------------

  fastify.get<{ Params: { entryId: string } }>(
    "/products/:entryId/units",
    {
      onRequest: read,
      schema: {
        tags: [tag],
        summary: "A product's units, with their stock and thresholds",
        operationId: "listProductUnits",
        description:
          "Every unit of the product the entry is, in display order: its own unit, and any " +
          "variants. Asked through any translation of the product, the answer is the same, " +
          "because stock belongs to the product and not to one language's row. The product's " +
          "own unit is materialised on the first read if no sale has made it yet, with its " +
          "opening balance: a 409 when the organisation has no default stock location to hold " +
          "it, and a 422 if the opening-balance reason is missing, as adding it to a cart would. " +
          "An entry that is not a product is a 404.",
        security: sec,
        params: productUnitsParamsSchema,
        response: {
          200: adminUnitListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    getProductUnits,
  );

  fastify.patch<{ Params: { id: string }; Body: ThresholdsBody }>(
    "/units/:id/thresholds",
    {
      onRequest: config,
      schema: {
        tags: [tag],
        summary: "Set a unit's low-stock and stop-sell thresholds",
        operationId: "setProductUnitThresholds",
        description:
          "At or below `lowStockThreshold` the operations alert warns; at or below " +
          "`stopSellThreshold` the unit is not sold. `null` clears either. A stop-sell threshold " +
          "above the low-stock one is refused: the sale would stop before anybody was told stock " +
          "was low. `maxPerOrder` caps how many one order may take of the unit (null clears " +
          "it): the cart refuses more with 422 `cart.max_per_order`, and the storefront says it. " +
          "Audited with both sides of the change.",
        security: sec,
        params: productUnitIdParamsSchema,
        body: unitThresholdsBodySchema,
        response: {
          200: adminUnitResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    patchProductUnitThresholds,
  );

  // --- a product's variants (M79 T79.3) --------------------------------------

  fastify.post<{ Params: { entryId: string }; Body: VariantBody }>(
    "/products/:entryId/units",
    {
      onRequest: config,
      schema: {
        tags: [tag],
        summary: "Create a variant of a product",
        operationId: "createProductVariant",
        description:
          "A variant is one combination of the options its product type offers (a size, a " +
          "colour). `optionValues` names one value per option. The product's first variant " +
          "decides which options the product uses, and every later one names exactly those. The " +
          "first variant is the product's own unit, given its option values: it keeps its id, " +
          "its stock and everything sold under it. A later variant starts with no stock. 422 " +
          "for a value outside an option's list, a missing or undeclared option, more options " +
          "than a product may vary by, or more variants than it may have on sale; 409 when the " +
          "product already has that combination, or another unit carries the code. Audited.",
        security: sec,
        params: productUnitsParamsSchema,
        body: createVariantBodySchema,
        response: {
          201: adminUnitResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postProductVariant,
  );

  fastify.patch<{ Params: { id: string }; Body: UnitPatchBody }>(
    "/units/:id",
    {
      onRequest: config,
      schema: {
        tags: [tag],
        summary: "Edit a product unit",
        operationId: "updateProductUnit",
        description:
          "Changes a unit's code, position, dimensions, sale window, or whether its quantity is " +
          "counted. `optionValues` changes which combination a variant is, and only while no " +
          "cart or order line names it: 409 once one does, and 422 on a product's own unit, " +
          "which is not a variant. 409 for a retired unit, for a combination the product " +
          "already has, and for a code another unit carries. Audited with both sides of what " +
          "changed.",
        security: sec,
        params: productUnitIdParamsSchema,
        body: patchUnitBodySchema,
        response: {
          200: adminUnitResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    patchProductUnit,
  );

  fastify.post<{ Params: { id: string }; Body: { reason: string } }>(
    "/units/:id/retire",
    {
      onRequest: config,
      schema: {
        tags: [tag],
        summary: "Retire a variant",
        operationId: "retireProductUnit",
        description:
          "A variant is retired, never deleted: the orders, holds and stock movements that name " +
          "it keep their row. A retired variant is offered to nobody, and its combination and " +
          "its code are free for a new one. The product reads as available from the variants " +
          "that remain, and as sold with none. 409 for a product's own unit (take the product " +
          "off sale instead) and for a variant already retired. Audited with the reason.",
        security: sec,
        params: productUnitIdParamsSchema,
        body: retireUnitBodySchema,
        response: {
          200: adminUnitResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    postProductUnitRetire,
  );

  // --- the images of an option's values (#1347) ------------------------------

  fastify.get<{ Params: { entryId: string } }>(
    "/products/:entryId/option-images",
    {
      onRequest: read,
      schema: {
        tags: [tag],
        summary: "The images of each value of a product's options",
        operationId: "listProductOptionImages",
        description:
          "Every value of the product's options that has images (`colour` = `red`), by option " +
          "then value, each with its images in order. Every variant with the value shows them on " +
          "the product's page. Asked through any translation of the product, the answer is the " +
          "same. An entry that is not a product is a 404.",
        security: sec,
        params: productUnitsParamsSchema,
        response: {
          200: optionImagesResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getProductOptionImages,
  );

  fastify.put<{ Params: { entryId: string }; Body: OptionMediaBody }>(
    "/products/:entryId/option-images",
    {
      onRequest: config,
      schema: {
        tags: [tag],
        summary: "Set the images of one value of a product's option",
        operationId: "setProductOptionImages",
        description:
          "Replaces the images of one value (`option`, `value`) with exactly `assetIds`, in " +
          "that order; an empty list removes them. The option is one the product type lets a " +
          "variant vary by, and the value one of its list, whether or not a variant has it yet. " +
          "Each asset is a public image of the product's organisation; 422 otherwise. An image " +
          "set here is in use, so the media library refuses to delete it until it is removed " +
          "here. Answers every value's images. Audited with both lists.",
        security: sec,
        params: productUnitsParamsSchema,
        body: setOptionImagesBodySchema,
        response: {
          200: optionImagesResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    putProductOptionImages,
  );

  fastify.get<{ Params: { id: string } }>(
    "/units/:id/locations",
    {
      onRequest: read,
      schema: {
        tags: [tag],
        summary: "What each stock location holds of a unit",
        operationId: "listProductUnitLocations",
        "x-stability": "experimental",
        description:
          "Every location of the unit's organisation, the default first, each with the quantity " +
          "the ledger says is there: the figure `POST /admin/inventory/transfers` checks a " +
          "source against. An empty location is listed with 0. The quantities add up to the " +
          "sum of the unit's movements. A quantity can be below nought, where stock was " +
          "written off a location it had been moved out of.",
        security: sec,
        params: productUnitIdParamsSchema,
        response: {
          200: unitLocationListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getProductUnitLocations,
  );

  fastify.get<{ Params: { id: string }; Querystring: UnitMovementQuery }>(
    "/units/:id/movements",
    {
      onRequest: read,
      schema: {
        tags: [tag],
        summary: "The stock movements of one unit",
        operationId: "listProductUnitMovements",
        "x-stability": "experimental",
        description:
          "Every movement of the unit's stock, newest first: the quantity, its reason, who " +
          "recorded it (null for one the system wrote) and the document that caused it. " +
          "`balance` is what all of them add up to, whatever the filter.",
        security: sec,
        params: productUnitIdParamsSchema,
        querystring: unitMovementQuerySchema,
        response: {
          200: unitMovementListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getProductUnitMovements,
  );

  fastify.post<{ Params: { id: string }; Body: StockAdjustBody }>(
    "/units/:id/movements",
    {
      // Named here as well as on the plugin: an `Idempotency-Key` is kept per
      // person, and the route says who that is where it opts in.
      onRequest: [fastify.authenticateAdmin, config],
      // A repeat after a lost answer counted the same delivery twice (#95).
      config: { idempotency: { required: false } },
      schema: {
        tags: [tag],
        summary: "Record stock for a unit",
        operationId: "recordProductUnitMovement",
        description:
          "Records one stock movement for one unit: a delivery, a write-off, a correction. " +
          "`reasonKey` is one of the shop's declared stock reasons and decides the kind of " +
          "movement; `quantity` is positive for stock coming in and negative for stock going " +
          "out, and must go the way the kind allows. A unit with no stock that receives some is " +
          "put on sale, and one emptied is taken off; a held unit is left as it is. The product " +
          "then reads as available from its units. 422 for a reason the shop has not declared " +
          "or has deactivated, one that a sale or a return writes, a quantity of zero or of the " +
          "wrong sign, and for taking out more than the unit has. `stockLocationId` says where the " +
          "stock is, the default location when left out; taking out more than that place holds is " +
          "422 `inventory.location_holds_less`: name the place it leaves. 404 for a place that is " +
          "not the organisation's; 409 for a delivery to a retired one, and when the organisation " +
          "has no default stock location. The movement records who wrote it. Send an " +
          "`Idempotency-Key` header and a repeat of this request is answered with the first " +
          "attempt's status and body, and records nothing.",
        security: sec,
        params: productUnitIdParamsSchema,
        body: stockAdjustBodySchema,
        response: {
          201: adminUnitResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postProductUnitMovement,
  );

  fastify.post<{ Body: StockTransferBody }>(
    "/transfers",
    {
      onRequest: [fastify.authenticateAdmin, config],
      // A repeat after a lost answer would move the stock twice (#132).
      config: { idempotency: { required: false } },
      schema: {
        tags: [tag],
        summary: "Move a unit's stock from one location to another",
        operationId: "transferProductUnitStock",
        description:
          "One transaction writes the movement out of `fromLocationId` and the movement into " +
          "`toLocationId`, under the `transfer` reason and one document id. The unit's total, " +
          "and so its availability, does not change. 422 when the source location holds less " +
          "than `quantity` (the same refusal as an adjustment below zero), or when the two " +
          "locations are the same; 404 for a unit or a location of another organisation. Send " +
          "an `Idempotency-Key` header and a repeat of this request is answered with the first " +
          "attempt's status and body, and moves nothing.",
        security: sec,
        body: stockTransferBodySchema,
        response: {
          201: stockTransferResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postStockTransfer,
  );
}
