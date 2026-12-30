import { namePlaces } from "../../plugins/place-names.js";
import type { FastifyInstance } from "fastify";
import {
  deleteAddress,
  getMyAddresses,
  patchAddress,
  postAddress,
  putAddressDefault,
} from "../../controllers/account/address.controller.js";
import {
  addressIdParamsSchema,
  addressListResponseSchema,
  addressResponseSchema,
  createAddressBodySchema,
  updateAddressBodySchema,
} from "../../models/account/address.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { PageRequest } from "../../utils/pagination.js";
import type { AddressBody } from "../../models/account/address.types.js";
import { addressListQuerySchema } from "../../models/account/address.schemas.js";

/**
 * The authenticated user's address book (registered under `/me/addresses`).
 * The default address is the one prefilled at checkout.
 */
export default function addressRoutes(fastify: FastifyInstance) {
  fastify.addHook("preSerialization", namePlaces);
  const secured = { cookieAuth: [] };

  fastify.get<{ Querystring: PageRequest }>(
    "/",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["profile"],
        summary: "List the user's saved addresses",
        operationId: "listMyAddresses",
        security: [secured],
        querystring: addressListQuerySchema,
        response: { 200: addressListResponseSchema, 400: errorRef, 401: errorRef },
      },
    },
    getMyAddresses,
  );

  fastify.post<{ Body: AddressBody }>(
    "/",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["profile"],
        summary: "Add a saved address (first one becomes the default)",
        operationId: "createMyAddress",
        description:
          "`zip` is free text, bounded only by length: postcode FORMAT is not validated against " +
          "`countryCode`, because per-country formats are reference data this instance does not " +
          "carry (#879, wave decision \u00a76.7). A postcode that belongs to another country is " +
          "therefore accepted here — and since #879 it can no longer pull a shipping zone from " +
          "that other country, because a zone naming countries only applies inside them. " +
          "The shop's `customer_required_fields` (a family name, a phone, a company) are asked " +
          "at checkout only: an address saved here without them is 201, and `POST /checkout/` " +
          "refuses it with 422 naming each missing field. A storefront that wants to ask before " +
          "the last step reads the rule and asks here.",
        security: [secured],
        body: createAddressBodySchema,
        response: {
          201: addressResponseSchema,
          400: errorRef,
          401: errorRef,
          // `divisionId` naming a place this instance does not know (#932).
          422: errorRef,
        },
      },
    },
    postAddress,
  );

  fastify.patch<{ Params: { id: string }; Body: AddressBody }>(
    "/:id",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["profile"],
        summary: "Update a saved address",
        operationId: "updateMyAddress",
        description:
          "`zip` is free text, bounded only by length — see the create for why (#879). The " +
          "shop's `customer_required_fields` are asked at checkout only, as on the create.",
        security: [secured],
        params: addressIdParamsSchema,
        body: updateAddressBodySchema,
        response: {
          200: addressResponseSchema,
          400: errorRef,
          401: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    patchAddress,
  );

  fastify.post<{ Params: { id: string } }>(
    "/:id/default",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["profile"],
        summary: "Make an address the default",
        operationId: "makeMyAddressDefault",
        security: [secured],
        params: addressIdParamsSchema,
        response: { 200: addressResponseSchema, 401: errorRef, 404: errorRef },
      },
    },
    putAddressDefault,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["profile"],
        summary: "Delete a saved address",
        operationId: "deleteMyAddress",
        security: [secured],
        params: addressIdParamsSchema,
        response: { 204: { type: "null" }, 401: errorRef, 404: errorRef },
      },
    },
    deleteAddress,
  );
}
