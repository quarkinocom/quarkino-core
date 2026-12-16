import type { FastifyInstance } from "fastify";
import {
  deletePhone,
  getMyPhones,
  patchPhone,
  postPhone,
  putPhonePrimary,
} from "../../controllers/account/user-phone.controller.js";
import {
  createUserPhoneBodySchema,
  updateUserPhoneBodySchema,
  userPhoneIdParamsSchema,
  userPhoneListQuerySchema,
  userPhoneListResponseSchema,
  userPhoneResponseSchema,
} from "../../models/account/user-phone.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { UserPhoneBody } from "../../models/account/user-phone.types.js";
import type { PageRequest } from "../../utils/pagination.js";

/**
 * The authenticated user's contact numbers (registered under `/me/phones`).
 *
 * Contact data, NOT the login identifier. `User.phone` is reached through the
 * profile and the auth routes and is untouched by everything here (M54 T54.1,
 * D54.4) — a person may hold as many numbers as they have, and two people may
 * hold the same one.
 */
export default function userPhoneRoutes(fastify: FastifyInstance) {
  const secured = { cookieAuth: [] };

  fastify.get<{ Querystring: PageRequest }>(
    "/",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["profile"],
        summary: "List the user's contact numbers",
        operationId: "listMyPhones",
        security: [secured],
        querystring: userPhoneListQuerySchema,
        response: { 200: userPhoneListResponseSchema, 400: errorRef, 401: errorRef },
      },
    },
    getMyPhones,
  );

  fastify.post<{ Body: UserPhoneBody }>(
    "/",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["profile"],
        summary: "Add a contact number (the first one becomes the primary)",
        operationId: "createMyPhone",
        security: [secured],
        body: createUserPhoneBodySchema,
        response: { 201: userPhoneResponseSchema, 400: errorRef, 401: errorRef },
      },
    },
    postPhone,
  );

  fastify.patch<{ Params: { id: string }; Body: UserPhoneBody }>(
    "/:id",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["profile"],
        summary: "Update a contact number",
        operationId: "updateMyPhone",
        security: [secured],
        params: userPhoneIdParamsSchema,
        body: updateUserPhoneBodySchema,
        response: { 200: userPhoneResponseSchema, 400: errorRef, 401: errorRef, 404: errorRef },
      },
    },
    patchPhone,
  );

  fastify.post<{ Params: { id: string } }>(
    "/:id/primary",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["profile"],
        summary: "Make a contact number the primary one",
        operationId: "makeMyPhonePrimary",
        security: [secured],
        params: userPhoneIdParamsSchema,
        response: { 200: userPhoneResponseSchema, 401: errorRef, 404: errorRef },
      },
    },
    putPhonePrimary,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["profile"],
        summary: "Delete a contact number (any address naming it keeps its other details)",
        operationId: "deleteMyPhone",
        security: [secured],
        params: userPhoneIdParamsSchema,
        response: { 204: { type: "null" }, 401: errorRef, 404: errorRef },
      },
    },
    deletePhone,
  );
}
