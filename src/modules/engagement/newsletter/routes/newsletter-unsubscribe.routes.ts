import type { FastifyInstance } from "fastify";
import { getUnsubscribe } from "../controllers/newsletter.controller.js";
import { confirmParamsSchema } from "../schemas/newsletter.schemas.js";

/**
 * The newsletter's way out (F-443). Its own plugin, mounted on no feature: the
 * link is in mails already delivered, and switching the newsletter off must not
 * kill it. The owner decided the GET way out keeps working for now, so its method
 * is unchanged.
 */
export default function newsletterUnsubscribeRoutes(fastify: FastifyInstance) {
  fastify.get<{ Params: { token: string } }>(
    "/unsubscribe/:token",
    {
      schema: {
        tags: ["newsletter"],
        summary: "One-click unsubscribe (GDPR); redirects to the storefront",
        operationId: "unsubscribeNewsletter",
        description:
          "Opened from the unsubscribe link in an email. Marks the subscriber UNSUBSCRIBED " +
          "(idempotently) and 302-redirects to `{PUBLIC_WEB_URL}/newsletter/unsubscribed?status=" +
          "unsubscribed|invalid`.",
        params: confirmParamsSchema,
      },
    },
    getUnsubscribe,
  );
}
