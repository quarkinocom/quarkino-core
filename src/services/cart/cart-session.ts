import type { FastifyReply, FastifyRequest } from "fastify";
import {
  createGuestCart,
  createUserCart,
  findCartByToken,
  findCartByUserId,
  type CartWithLines,
} from "../../repositories/cart/cart.repository.js";
import { mergeCartsOnLogin } from "./cart.service.js";
import { generateOpaqueToken } from "../../utils/crypto.js";
import { cartCookieName, clearCartCookie, setCartCookie } from "../../utils/cookies.js";
import { storefrontOrganization } from "../organization/storefront-key.service.js";

/**
 * Resolves the cart for a request: a signed-in user gets their cart (merging any
 * guest bag on this first authenticated access — the lazy "merge on login" — and
 * dropping the guest cookie); a guest gets the cart named by the `cart_token`
 * cookie, creating one (and the cookie) on first touch. Shared by the cart API
 * and checkout so both see the same cart.
 *
 * `userId` is who the request is for. It defaults to `authUserId`, which only
 * `authenticateOptional` sets: a route behind the required `authenticate` (a
 * `/me` route) has the person in `request.user` instead, and must pass it, or
 * it is served a new guest basket on every call.
 */
export async function resolveCartForRequest(
  request: FastifyRequest,
  reply: FastifyReply,
  userId: string | undefined = request.authUserId,
): Promise<CartWithLines> {
  const config = request.server.config;
  // The storefront the request declared, or root when it declared none, which
  // is what every cart was before #1106.
  const organizationId = storefrontOrganizationOf(request);
  const cookie = cartCookieName(request.storefront);
  const token = request.cookies[cookie];

  if (userId) {
    if (token) {
      const merged = await mergeCartsOnLogin(token, userId, organizationId);
      clearCartCookie(reply, config, cookie);
      return merged;
    }
    return (
      (await findCartByUserId(userId, organizationId)) ??
      (await createUserCart(userId, organizationId))
    );
  }

  if (token) {
    const existing = await findCartByToken(token, organizationId);
    if (existing) return existing;
  }
  const newToken = generateOpaqueToken();
  const cart = await createGuestCart(newToken, organizationId);
  setCartCookie(reply, config, newToken, cookie);
  return cart;
}

/** The organisation a public request is for: its storefront's, or root when it sent no key. */
export function storefrontOrganizationOf(request: FastifyRequest): string {
  return storefrontOrganization(request);
}

/** The guest-cart cookie this request's storefront reads (#1106). */
export function cartTokenOf(request: FastifyRequest): string | null {
  return request.cookies[cartCookieName(request.storefront)] ?? null;
}
