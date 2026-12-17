import type { FastifyInstance } from "fastify";
import { mintStepUpToken } from "../../src/services/security/step-up.service.js";

/**
 * The headers of a request made by the cookie's own user after a fresh step-up,
 * presented the way a client that keeps its own tokens presents it
 * (`X-Step-Up-Token`). Minted by the product's own `mintStepUpToken`, so a test
 * proves the check accepts what the product issues.
 *
 * A change to the factors of an account that already has one asks for this
 * (F-006, F-009); `stepUp: false` gives the same request without it.
 */
export async function asCookieUser(
  app: FastifyInstance,
  cookie: string | undefined,
  options: { stepUp?: boolean } = {},
): Promise<Record<string, string>> {
  if (!cookie) return {};
  const headers: Record<string, string> = { cookie };
  if (options.stepUp ?? true) {
    const token = /access_token=([^;]+)/.exec(cookie)?.[1];
    let userId: string | undefined;
    try {
      userId = token ? app.jwt.decode<{ userId?: string }>(token)?.userId : undefined;
    } catch {
      userId = undefined; // a garbage token: the request goes as it is, to be refused
    }
    if (userId) headers["x-step-up-token"] = (await mintStepUpToken(app, userId)).token;
  }
  return headers;
}
