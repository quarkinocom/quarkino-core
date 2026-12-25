import type { FastifyInstance } from "fastify";
import { instanceOnly } from "../../plugins/instance-guard.js";
import {
  getCustomerTaxProfileForAdmin,
  postCustomerVatIdConfirmation,
  postVatIdValidation,
  putCustomerTaxProfileForAdmin,
} from "../../controllers/commerce/customer-tax.controller.js";
import {
  confirmVatIdBodySchema,
  customerIdParamsSchema,
  customerTaxProfileResponseSchema,
  updateCustomerTaxProfileBodySchema,
  vatIdValidateBodySchema,
  vatIdValidateResponseSchema,
} from "../../models/commerce/customer-tax.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * A buyer's tax status (M29 T29.8).
 *
 * ## What this comment used to say, and why it was wrong (#964)
 *
 * It said "behind `orders:manage`", and so did the controller and the service.
 * Every guard in this file is `users.*`, which `orders:manage` never reaches —
 * so the documented boundary and the enforced one had nothing to do with each
 * other, in both directions: the order desk the comment describes was refused
 * outright, and an account administrator with no order or tax grant decided
 * customers' tax.
 *
 * The boundary is the one the code always drew, with ONE act carved out of it.
 * Reading and writing a customer's tax profile is customer administration and
 * stays with `users.*`. **Vouching for a VAT number is not**: with no registry
 * provider configured — the default — `isConfirmedVatId` refuses every
 * format-only id, so the manual confirmation is the only route by which a
 * cross-border sale becomes a reverse charge. It zero-rates the sale, and if
 * the number turns out not to exist the seller carries the tax.
 *
 * So the confirmation is `users.tax_confirm.create`, its own grant on the
 * `orders.reopen` precedent. Everything else is unchanged, and nobody who could
 * administer a customer yesterday has lost anything except the power to make
 * their sales tax-free.
 */
export default function adminCustomerTaxRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  // `users.view`: validating a number is a format check that discloses nothing
  // about a customer and creates nothing (#964, and the #865 family).
  const can_validate = fastify.requirePermission("users.view", "users.view");
  const can_view = [
    fastify.requirePermission("users.view", "users.view"),
    instanceOnly("users.view", "user.instance_only"),
  ];
  const can_edit = [
    fastify.requirePermission("users.edit", "users.edit"),
    instanceOnly("users.edit", "user.instance_only"),
  ];
  // The money act on this surface, and the only one (#964).
  const can_confirm = [
    fastify.requirePermission("users.tax_confirm.create", "users.tax_confirm.create"),
    instanceOnly("users.tax_confirm.create", "user.instance_only"),
  ];

  const tag = "admin-tax";
  const sec = [{ cookieAuth: [] }];
  type Params = { userId: string };
  // Split by what a route can produce (#1095): the profile read refuses nothing
  // a 422 describes, and the VAT check answers a malformed id as `valid: false`
  // with a reason — a 200 — rather than refusing it.
  const reads = { 401: errorRef, 403: errorRef, 404: errorRef };
  const errors = { ...reads, 422: errorRef };

  fastify.post<{ Body: { vatId: string; force?: boolean } }>(
    "/vat-id/validate",
    {
      onRequest: can_validate,
      schema: {
        tags: [tag],
        summary: "Check a VAT number",
        operationId: "validateVatId",
        description:
          "Validates the format offline and, when a registry provider is configured, confirms " +
          "the number remotely. A number that could not be confirmed comes back `unverified` " +
          "and `confirmed: false` — it never grants a reverse charge.",
        security: sec,
        body: vatIdValidateBodySchema,
        response: { 200: vatIdValidateResponseSchema, 400: errorRef, ...reads },
      },
    },
    postVatIdValidation,
  );

  fastify.get<{ Params: Params }>(
    "/customers/:userId/tax-profile",
    {
      onRequest: can_view,
      schema: {
        tags: [tag],
        summary: "Read a customer's tax details",
        operationId: "getCustomerTaxProfile",
        security: sec,
        params: customerIdParamsSchema,
        response: { 200: customerTaxProfileResponseSchema, ...reads },
      },
    },
    getCustomerTaxProfileForAdmin,
  );

  fastify.put<{ Params: Params; Body: Record<string, unknown> }>(
    "/customers/:userId/tax-profile",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Write a customer's tax details",
        operationId: "setCustomerTaxProfile",
        description:
          "Setting `taxExempt` needs an `exemptionReference`. An expired " +
          "`exemptionValidUntil` stops exempting on its own — nothing has to un-tick the flag.",
        security: sec,
        params: customerIdParamsSchema,
        body: updateCustomerTaxProfileBodySchema,
        response: { 200: customerTaxProfileResponseSchema, 400: errorRef, ...errors },
      },
    },
    putCustomerTaxProfileForAdmin,
  );

  fastify.post<{ Params: Params; Body: { valid: boolean; note?: string | null } }>(
    "/customers/:userId/vat-id/confirm",
    {
      onRequest: can_confirm,
      schema: {
        tags: [tag],
        summary: "Vouch for a customer's VAT number",
        operationId: "confirmCustomerVatId",
        description:
          "Records that an admin verified the number out of band. This is the only way an id " +
          "the registry could not confirm becomes eligible for a reverse charge, so it is " +
          "audited under its own action.",
        security: sec,
        params: customerIdParamsSchema,
        body: confirmVatIdBodySchema,
        response: { 200: customerTaxProfileResponseSchema, 400: errorRef, ...errors },
      },
    },
    postCustomerVatIdConfirmation,
  );
}
