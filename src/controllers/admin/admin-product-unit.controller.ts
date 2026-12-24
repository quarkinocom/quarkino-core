import {
  listUnitMovements,
  type UnitMovementQuery,
} from "../../services/inventory/unit-movements.service.js";
import {
  transferUnitStock,
  type StockTransferBody,
} from "../../services/inventory/stock-transfer.service.js";
import type { FastifyReply, FastifyRequest } from "fastify";
import { adminAccess } from "../../services/authz/admin-access.js";
import {
  listStockLocationsForAdmin,
  listUnitLocations,
} from "../../services/inventory/stock-location.service.js";
import {
  listUnitsForAdmin,
  setUnitThresholds,
  type ThresholdsBody,
} from "../../services/inventory/unit-admin.service.js";
import {
  adjustUnitStock,
  type StockAdjustBody,
} from "../../services/inventory/stock-adjust.service.js";
import {
  createVariant,
  retireUnit,
  updateUnit,
  type UnitPatchBody,
  type VariantBody,
} from "../../services/inventory/variant-admin.service.js";
import {
  listOptionMediaForAdmin,
  setOptionMedia,
  type OptionMediaBody,
} from "../../services/inventory/option-media.service.js";

/**
 * A product's units, and the stock thresholds an operator sets on one (#1280).
 * The organisation reach is the route's own permission's.
 */

export async function getProductUnits(
  request: FastifyRequest<{ Params: { entryId: string } }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(
      await listUnitsForAdmin(
        request.params.entryId,
        adminAccess(request.adminUser!, "inventory.view"),
      ),
    );
}

export async function patchProductUnitThresholds(
  request: FastifyRequest<{ Params: { id: string }; Body: ThresholdsBody }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(
      await setUnitThresholds(
        request.params.id,
        request.body,
        adminAccess(request.adminUser!, "inventory.config"),
        request.adminUser!.id,
      ),
    );
}

export async function postProductVariant(
  request: FastifyRequest<{ Params: { entryId: string }; Body: VariantBody }>,
  reply: FastifyReply,
) {
  return reply
    .code(201)
    .send(
      await createVariant(
        request.params.entryId,
        request.body,
        adminAccess(request.adminUser!, "inventory.config"),
        request.adminUser!.id,
      ),
    );
}

export async function patchProductUnit(
  request: FastifyRequest<{ Params: { id: string }; Body: UnitPatchBody }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(
      await updateUnit(
        request.params.id,
        request.body,
        adminAccess(request.adminUser!, "inventory.config"),
        request.adminUser!.id,
      ),
    );
}

export async function postProductUnitRetire(
  request: FastifyRequest<{ Params: { id: string }; Body: { reason: string } }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(
      await retireUnit(
        request.params.id,
        request.body,
        adminAccess(request.adminUser!, "inventory.config"),
        request.adminUser!.id,
      ),
    );
}

/** What happened to one unit's stock (#93). */
export async function getProductUnitMovements(
  request: FastifyRequest<{ Params: { id: string }; Querystring: UnitMovementQuery }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(
      await listUnitMovements(
        request.params.id,
        request.query,
        adminAccess(request.adminUser!, "inventory.view"),
      ),
    );
}

export async function postProductUnitMovement(
  request: FastifyRequest<{ Params: { id: string }; Body: StockAdjustBody }>,
  reply: FastifyReply,
) {
  return reply
    .code(201)
    .send(
      await adjustUnitStock(
        request.params.id,
        request.body,
        adminAccess(request.adminUser!, "inventory.config"),
        request.adminUser!.id,
      ),
    );
}

/** The locations a transfer may name, narrowed to the operator's organisations (#172). */
export async function getStockLocations(request: FastifyRequest, reply: FastifyReply) {
  return reply
    .code(200)
    .send(await listStockLocationsForAdmin(adminAccess(request.adminUser!, "inventory.view")));
}

/** What each location holds of one unit (#172). */
export async function getProductUnitLocations(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(
      await listUnitLocations(request.params.id, adminAccess(request.adminUser!, "inventory.view")),
    );
}

/** Stock moves between two locations of one unit (#132). */
export async function postStockTransfer(
  request: FastifyRequest<{ Body: StockTransferBody }>,
  reply: FastifyReply,
) {
  return reply.code(201).send({
    transfer: await transferUnitStock(
      request.body,
      adminAccess(request.adminUser!, "inventory.config"),
      request.adminUser!.id,
    ),
  });
}

/** The images of each value of a product's options (#1347). */
export async function getProductOptionImages(
  request: FastifyRequest<{ Params: { entryId: string } }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(
      await listOptionMediaForAdmin(
        request.params.entryId,
        adminAccess(request.adminUser!, "inventory.view"),
        request.server.config.PUBLIC_APP_URL,
      ),
    );
}

export async function putProductOptionImages(
  request: FastifyRequest<{ Params: { entryId: string }; Body: OptionMediaBody }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(
      await setOptionMedia(
        request.params.entryId,
        request.body,
        adminAccess(request.adminUser!, "inventory.config"),
        request.adminUser!.id,
        request.server.config.PUBLIC_APP_URL,
      ),
    );
}
