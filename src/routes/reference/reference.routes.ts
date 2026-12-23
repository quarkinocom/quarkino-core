import type { FastifyInstance } from "fastify";
import {
  getPublicDivisionHandler,
  listCountriesHandler,
  listProvincesHandler,
  listPublicDivisionsHandler,
  searchPublicDivisionsHandler,
} from "../../controllers/reference/reference.controller.js";
import { errorRef } from "../../models/common.schemas.js";
import type { DivisionLevel } from "../../generated/prisma/client.js";
import {
  publicChildrenQuerySchema,
  publicDivisionListResponseSchema,
  publicDivisionParamsSchema,
  publicDivisionResponseSchema,
  publicSearchQuerySchema,
} from "../../models/geo/division-public.schemas.js";

const countrySchema = {
  type: "object",
  required: ["code", "name", "isEu"],
  properties: {
    code: { type: "string", examples: ["IT"] },
    name: { type: "string", examples: ["Italy"] },
    region: { type: ["string", "null"] },
    isEu: { type: "boolean" },
  },
} as const;

const provinceSchema = {
  type: "object",
  required: ["id", "code", "name"],
  properties: {
    id: {
      type: "string",
      description:
        "The province's place id: the `divisionId` an address stores, and the `parentId` for `/reference/divisions` to ask for its cities.",
    },
    code: { type: "string", examples: ["IT-65"] },
    name: { type: "string", examples: ["Abruzzo"] },
  },
} as const;

/**
 * Public ISO 3166 reference data — countries (with an `isEu` flag driving the
 * EU-free-shipping rule) and each country's subdivisions. Read-only, long-cached.
 */
export default function referenceRoutes(fastify: FastifyInstance) {
  fastify.get(
    "/countries",
    {
      schema: {
        tags: ["reference"],
        summary: "List all countries (ISO 3166-1, with the EU flag)",
        operationId: "listCountries",
        response: {
          200: {
            type: "object",
            required: ["countries"],
            properties: { countries: { type: "array", items: countrySchema } },
          },
        },
      },
    },
    listCountriesHandler,
  );

  fastify.get<{ Params: { code: string } }>(
    "/countries/:code/provinces",
    {
      schema: {
        tags: ["reference"],
        summary: "List a country's subdivisions (ISO 3166-2)",
        operationId: "listCountryProvinces",
        params: {
          type: "object",
          required: ["code"],
          properties: { code: { type: "string", examples: ["IT"] } },
        },
        response: {
          200: {
            type: "object",
            required: ["provinces"],
            properties: { provinces: { type: "array", items: provinceSchema } },
          },
          404: errorRef,
        },
      },
    },
    listProvincesHandler,
  );

  fastify.get<{ Querystring: { parentId: string; page?: number; pageSize?: number } }>(
    "/divisions",
    {
      schema: {
        tags: ["reference"],
        summary: "List the places inside a place (a province's cities, a city's districts)",
        operationId: "listPublicDivisions",
        description:
          "Active places only, in the operator's order, named in the request's language. `hasChildren` says whether to ask one level further down.",
        querystring: publicChildrenQuerySchema,
        response: { 200: publicDivisionListResponseSchema, 400: errorRef, 404: errorRef },
      },
    },
    listPublicDivisionsHandler,
  );

  fastify.get<{
    Querystring: {
      q: string;
      country?: string;
      within?: string;
      level?: DivisionLevel;
      page?: number;
      pageSize?: number;
    };
  }>(
    "/divisions/search",
    {
      schema: {
        tags: ["reference"],
        summary: "Find a place by the start of its name, inside a country or a place",
        operationId: "searchPublicDivisions",
        description:
          "Active places only, each with its ancestors so two places of one name can be told apart.",
        querystring: publicSearchQuerySchema,
        response: { 200: publicDivisionListResponseSchema, 400: errorRef, 404: errorRef },
      },
    },
    searchPublicDivisionsHandler,
  );

  fastify.get<{ Params: { id: string } }>(
    "/divisions/:id",
    {
      schema: {
        tags: ["reference"],
        summary: "Get one place with its ancestors (to prefill an address form)",
        operationId: "getPublicDivision",
        params: publicDivisionParamsSchema,
        response: { 200: publicDivisionResponseSchema, 400: errorRef, 404: errorRef },
      },
    },
    getPublicDivisionHandler,
  );
}
