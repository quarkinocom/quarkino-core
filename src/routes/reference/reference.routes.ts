import type { FastifyInstance } from "fastify";
import {
  listCountriesHandler,
  listProvincesHandler,
} from "../../controllers/reference/reference.controller.js";
import { errorRef } from "../../models/common.schemas.js";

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
  required: ["code", "name"],
  properties: {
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
}
