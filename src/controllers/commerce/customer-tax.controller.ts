import { permissionGranted } from "../../services/authz/catalog.js";
import type { FastifyReply, FastifyRequest } from "fastify";
import {
  confirmCustomerVatIdManually,
  describeCustomerTaxProfile,
  getCustomerTaxProfile,
  saveCustomerTaxProfile,
  type CustomerTaxProfileInput,
} from "../../services/commerce/tax/customer-tax.service.js";
import { validateVatId } from "../../services/commerce/tax/vat-id-validator.js";
import { isConfirmedVatId } from "../../services/commerce/tax/treatment.js";
import { maskVatId } from "../../services/commerce/tax/vat-id.js";
import { AuditAction, AuditTargetType, recordAudit } from "../../services/audit/audit.service.js";
import { findUserById } from "../../repositories/user/user.repository.js";
import { ForbiddenError, NotFoundError, ValidationError } from "../../utils/app-error.js";

/**
 * VAT ids and customer tax profiles (M29 T29.8).
 *
 * A VAT id is personal data AND a commercial credential, so this controller
 * holds two lines: the response never echoes an unmasked id to a reader who is
 * not the owner or an `orders:manage` admin, and the audit trail records the
 * mask rather than the number.
 */

interface UserParams {
  userId: string;
}

interface TaxProfileBody extends Omit<CustomerTaxProfileInput, "exemptionValidUntil"> {
  exemptionValidUntil?: string | null;
  revalidate?: boolean;
}

/** Turn the wire body into service input, rejecting an unparseable date. */
function toInput(body: TaxProfileBody): CustomerTaxProfileInput {
  const { exemptionValidUntil, ...rest } = body;
  if (exemptionValidUntil === undefined) return rest;
  if (exemptionValidUntil === null) return { ...rest, exemptionValidUntil: null };
  const parsed = new Date(exemptionValidUntil);
  if (Number.isNaN(parsed.getTime())) {
    throw new ValidationError({ exemptionValidUntil: "tax.invalid_date" });
  }
  return { ...rest, exemptionValidUntil: parsed };
}

/** Whether this body leaves the exemption other than the profile has it. */
function changesExemption(
  input: CustomerTaxProfileInput,
  stored: Awaited<ReturnType<typeof getCustomerTaxProfile>>,
) {
  const { taxExempt, exemptionReference, exemptionValidUntil, exemptionNote } = input;
  return (
    (taxExempt !== undefined && taxExempt !== (stored?.taxExempt ?? false)) ||
    (exemptionReference !== undefined &&
      exemptionReference !== (stored?.exemptionReference ?? null)) ||
    (exemptionValidUntil !== undefined &&
      exemptionValidUntil?.getTime() !== stored?.exemptionValidUntil?.getTime()) ||
    (exemptionNote !== undefined && exemptionNote !== (stored?.exemptionNote ?? null))
  );
}

/** Confirm a VAT id on demand — the "check this number" button. */
export async function postVatIdValidation(
  request: FastifyRequest<{ Body: { vatId: string; force?: boolean } }>,
  reply: FastifyReply,
) {
  const record = await validateVatId(request.body.vatId, {
    ...(request.body.force === undefined ? {} : { force: request.body.force }),
  });
  return reply.code(200).send({
    vatId: record.vatId,
    countryCode: record.countryCode,
    valid: record.valid,
    checksumVerified: record.checksumVerified,
    source: record.source,
    unverified: record.unverified,
    confirmed: isConfirmedVatId(record),
    registeredName: record.name ?? null,
    ...(record.formatReason ? { reason: record.formatReason } : {}),
  });
}

export async function getMyTaxProfile(request: FastifyRequest, reply: FastifyReply) {
  const profile = await getCustomerTaxProfile(request.user.userId);
  // The owner sees their own number in full — they typed it.
  return reply.code(200).send({ profile: describeCustomerTaxProfile(profile, { reveal: true }) });
}

export async function putMyTaxProfile(
  request: FastifyRequest<{ Body: TaxProfileBody }>,
  reply: FastifyReply,
) {
  // A customer may declare a business and a VAT id; an exemption certificate is
  // an admin's decision, so those keys are not in this route's schema.
  const saved = await saveCustomerTaxProfile(request.user.userId, toInput(request.body));
  return reply.code(200).send({ profile: describeCustomerTaxProfile(saved, { reveal: true }) });
}

async function assertCustomer(userId: string): Promise<void> {
  const user = await findUserById(userId);
  if (!user || user.deletedAt) throw new NotFoundError({ messageKey: "user.not_found" });
}

/**
 * May this admin read a customer's VAT number IN FULL (#964)?
 *
 * `describeCustomerTaxProfile` has always had a masked projection and `reveal:
 * false` had no caller anywhere — all five call sites passed `true` — so the
 * service described a control that did not exist and `maskVatId` reached only
 * the audit metadata.
 *
 * It has one now, and it is the honest split: whoever may VOUCH for the number
 * may read it, because vouching is a statement about the digits. An
 * administrator who may edit a customer's tax profile without that grant can
 * still see that a number is there, set the exemption and revalidate — they
 * simply do not get the digits, which is the data-minimisation the masked
 * branch was written for.
 */
function mayRevealVatId(request: FastifyRequest): boolean {
  const admin = request.adminUser;
  if (!admin) return false;
  return permissionGranted(admin.grants, "users.tax_confirm.create");
}

export async function getCustomerTaxProfileForAdmin(
  request: FastifyRequest<{ Params: UserParams }>,
  reply: FastifyReply,
) {
  await assertCustomer(request.params.userId);
  const profile = await getCustomerTaxProfile(request.params.userId);
  return reply.code(200).send({
    profile: describeCustomerTaxProfile(profile, {
      reveal: mayRevealVatId(request),
      forOperator: true,
    }),
  });
}

export async function putCustomerTaxProfileForAdmin(
  request: FastifyRequest<{ Params: UserParams; Body: TaxProfileBody }>,
  reply: FastifyReply,
) {
  const { userId } = request.params;
  await assertCustomer(userId);
  const { revalidate, ...body } = request.body;
  // An exemption decides money, so it is vouched for like a VAT id is: `users.edit` opens the
  // profile, `users.tax_confirm.create` opens the exemption on it (F-490). A form
  // that sends the exemption back as it read it touches nothing.
  const input = toInput(body);
  if (!mayRevealVatId(request) && changesExemption(input, await getCustomerTaxProfile(userId))) {
    throw new ForbiddenError({ messageKey: "tax.exemption_needs_confirm_capability" });
  }
  const saved = await saveCustomerTaxProfile(userId, input, {
    ...(revalidate === undefined ? {} : { revalidate }),
  });
  await recordAudit(
    {
      actorId: request.user.userId,
      action: AuditAction.CustomerTaxProfileWrite,
      targetType: AuditTargetType.CustomerTaxProfile,
      targetId: userId,
      metadata: { vatId: maskVatId(saved.vatId), taxExempt: saved.taxExempt },
    },
    request.log,
  );
  return reply.code(200).send({
    profile: describeCustomerTaxProfile(saved, {
      reveal: mayRevealVatId(request),
      forOperator: true,
    }),
  });
}

/**
 * Record that an admin confirmed the id out of band. Deliberately its own
 * endpoint: it is the one action that turns an unverified number into one that
 * grants a reverse charge, so it is audited on its own action key.
 */
export async function postCustomerVatIdConfirmation(
  request: FastifyRequest<{ Params: UserParams; Body: { valid: boolean; note?: string | null } }>,
  reply: FastifyReply,
) {
  const { userId } = request.params;
  await assertCustomer(userId);
  const saved = await confirmCustomerVatIdManually(userId, {
    valid: request.body.valid,
    ...(request.body.note === undefined ? {} : { note: request.body.note }),
  });
  await recordAudit(
    {
      actorId: request.user.userId,
      action: AuditAction.VatIdConfirm,
      targetType: AuditTargetType.CustomerTaxProfile,
      targetId: userId,
      metadata: { vatId: maskVatId(saved.vatId), valid: request.body.valid },
    },
    request.log,
  );
  return reply
    .code(200)
    .send({ profile: describeCustomerTaxProfile(saved, { reveal: true, forOperator: true }) });
}
