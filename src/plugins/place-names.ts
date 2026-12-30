import type { FastifyReply, FastifyRequest } from "fastify";
import { resolveRequestLocale } from "../i18n/request-locale.js";
import { NO_PLACE_NAMES, placeNamesOf, type PlaceNames } from "../services/geo/place-names.js";

/**
 * `cityName` and `provinceName` on every address an answer carries.
 *
 * An address stores its city and its province as text, and one that was filled
 * from its place stores the place's base name, whatever language the reader
 * has. These are the same two in the reader's language, read from the place
 * (`divisionId`) when the answer is made and stored nowhere, so an order's
 * frozen `shipTo` stays what was frozen.
 *
 * A `preSerialization` hook of the plugins whose routes answer an address, and
 * not a step of each mapper: an order is answered by some thirty operations,
 * and a mapper is synchronous, so each would have had to remember it.
 */

type Json = Record<string, unknown>;

/** Where an address is found in an answer, and what may hold one of those. */
const ADDRESS_KEYS = new Set(["shipTo", "address", "addresses", "deliveries"]);
const HOLDER_KEYS = new Set(["order", "orders", "invoice", "user"]);

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The answer with `each` applied to every address in it; the rest is the same objects. */
function mapAddresses(payload: Json, each: (address: Json) => Json): Json {
  const within = (value: unknown, visit: (one: Json) => Json): unknown =>
    Array.isArray(value)
      ? value.map((one: unknown) => (isObject(one) ? visit(one) : one))
      : isObject(value)
        ? visit(value)
        : value;
  return Object.fromEntries(
    Object.entries(payload).map(([key, value]) => {
      if (ADDRESS_KEYS.has(key)) return [key, within(value, each)];
      if (HOLDER_KEYS.has(key)) return [key, within(value, (one) => mapAddresses(one, each))];
      return [key, value];
    }),
  );
}

export async function namePlaces(
  request: FastifyRequest,
  _reply: FastifyReply,
  payload: unknown,
): Promise<unknown> {
  if (!isObject(payload)) return payload;
  const ids: string[] = [];
  let addresses = 0;
  mapAddresses(payload, (address) => {
    addresses += 1;
    if (typeof address.divisionId === "string") ids.push(address.divisionId);
    return address;
  });
  if (addresses === 0) return payload;

  let names = new Map<string, PlaceNames>();
  if (ids.length > 0) {
    try {
      names = await placeNamesOf(ids, await resolveRequestLocale(request));
    } catch (error) {
      // What the request did is done, an order placed among it: a name that
      // could not be read is no reason to answer that it failed.
      request.log.warn({ err: error }, "the places of an answer's addresses could not be named");
    }
  }
  return mapAddresses(payload, (address) => ({
    ...address,
    ...(names.get(String(address.divisionId)) ?? NO_PLACE_NAMES),
  }));
}
