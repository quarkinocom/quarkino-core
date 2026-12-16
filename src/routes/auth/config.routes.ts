import type { FastifyInstance } from "fastify";
import { getAuthConfig } from "../../controllers/auth/auth.controller.js";
import { authConfigResponseSchema } from "../../models/auth/auth.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * How this instance lets people in (M34 T34.4a).
 *
 * Its own file, as the breakdown specified. It is the only PUBLIC,
 * pre-authentication endpoint under `/auth` — everything else there is a step
 * in a sign-in — and it belongs with the other things a client reads before it
 * knows anything, beside `GET /config/` and `GET /settings/`.
 */
export default function authConfigRoutes(fastify: FastifyInstance) {
  fastify.get(
    "/config",
    {
      config: {
        // A pre-authentication endpoint is a fingerprinting surface. Bounded
        // well above any legitimate login screen's needs — a client reads this
        // once per page load, not once per keystroke.
        rateLimit: { max: 60, timeWindow: "1 minute" },
      },
      schema: {
        tags: ["auth"],
        summary: "How this instance lets people in",
        operationId: "getAuthConfig",
        description:
          "What a sign-in screen needs to render itself: the identifiers accepted, the methods " +
          "offered, whether registration is open, the password minimum for client-side hinting, " +
          "and the anti-automation thresholds. Public by nature — it is read before anybody has " +
          "authenticated. Contains no secret of any kind: not the Google client secret, not the " +
          "OTP pepper, not the CAPTCHA secret that lives in the same settings group. " +
          "**Describes; does not enforce** — turning a method off makes it unusable at the " +
          "endpoint in T34.4b, and until then this reports what the server actually does.",
        response: { 200: authConfigResponseSchema, 429: errorRef },
      },
    },
    getAuthConfig,
  );
}
