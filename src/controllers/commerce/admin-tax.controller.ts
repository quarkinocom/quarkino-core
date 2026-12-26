import { adminAccess } from "../../services/authz/admin-access.js";
import { speaksForTheInstance } from "../../services/authz/org-reach.js";
import { isPersonOf } from "../../services/user/person-reach.js";
import type { FastifyReply, FastifyRequest } from "fastify";
import {
  createTaxClassForAdmin,
  deleteTaxClassForAdmin,
  createTaxRateForAdmin,
  createTaxZoneForAdmin,
  deleteTaxRateForAdmin,
  deleteTaxZoneForAdmin,
  getTaxClassForAdmin,
  getTaxRateForAdmin,
  getTaxZoneForAdmin,
  listTaxClassesForAdmin,
  listTaxRatesForAdmin,
  listTaxZonesForAdmin,
  updateTaxClassForAdmin,
  updateTaxRateForAdmin,
  updateTaxZoneForAdmin,
  type TaxClassBody,
  type TaxRateBody,
  type TaxZoneBody,
} from "../../services/commerce/tax/tax-admin.service.js";
import { resolveTaxRate } from "../../services/commerce/tax/tax.service.js";
import { resolveTaxContext } from "../../services/commerce/tax/tax-context.service.js";
import type { SupplyKind } from "../../services/commerce/tax/place-of-supply.js";
import {
  AuditAction,
  AuditTargetType,
  recordAudit,
  type AuditActionValue,
} from "../../services/audit/audit.service.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { orgScopeFor } from "../../services/authz/scope.js";
import { ROOT_ORGANIZATION_ID } from "../../services/organization/constants.js";
import { BadRequestError, NotFoundError } from "../../utils/app-error.js";
import { findUserById } from "../../repositories/user/user.repository.js";
import type { PageRequest } from "../../utils/pagination.js";

/**
 * Tax administration (M29 T29.6). Every write is audited: a tax rate is the one
 * piece of configuration whose change has a legal consequence, so "who changed
 * it, when, to what" is not optional.
 */

type IdParams = { id: string };

async function audit(
  request: FastifyRequest,
  action: AuditActionValue,
  targetType: string,
  targetId: string,
  metadata?: Prisma.InputJsonValue,
) {
  await recordAudit(
    {
      actorId: request.user.userId,
      action,
      targetType,
      targetId,
      ...(metadata ? { metadata } : {}),
    },
    request.log,
  );
}

export async function getTaxClasses(
  request: FastifyRequest<{ Querystring: PageRequest }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await listTaxClassesForAdmin(request.query));
}

export async function getTaxClass(
  request: FastifyRequest<{ Params: IdParams }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await getTaxClassForAdmin(request.params.id));
}

export async function getTaxZone(
  request: FastifyRequest<{ Params: IdParams }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await getTaxZoneForAdmin(request.params.id));
}

export async function getTaxRate(
  request: FastifyRequest<{ Params: IdParams }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await getTaxRateForAdmin(request.params.id));
}

/** A zone is the instance's: the reach the three zone writes are asked about (#97). */
function zoneReach(request: FastifyRequest) {
  return {
    organizationId: request.adminUser!.organization?.id ?? ROOT_ORGANIZATION_ID,
    orgScope: orgScopeFor(request.adminUser!.grants, "tax.edit"),
  };
}

export async function deleteTaxZone(
  request: FastifyRequest<{ Params: IdParams }>,
  reply: FastifyReply,
) {
  const { key } = await deleteTaxZoneForAdmin(request.params.id, zoneReach(request));
  await audit(request, AuditAction.TaxZoneDelete, AuditTargetType.TaxZone, key);
  return reply.code(204).send();
}

export async function deleteTaxClass(
  request: FastifyRequest<{ Params: IdParams }>,
  reply: FastifyReply,
) {
  const { key } = await deleteTaxClassForAdmin(request.params.id, zoneReach(request));
  await audit(request, AuditAction.TaxClassDelete, AuditTargetType.TaxClass, key);
  return reply.code(204).send();
}

export async function deleteTaxRate(
  request: FastifyRequest<{ Params: IdParams }>,
  reply: FastifyReply,
) {
  const { id, name, taxClassKey, taxZoneKey } = await deleteTaxRateForAdmin(request.params.id, {
    organizationId: request.adminUser!.organization?.id ?? ROOT_ORGANIZATION_ID,
    orgScope: orgScopeFor(request.adminUser!.grants, "tax.edit"),
  });
  await audit(request, AuditAction.TaxRateDelete, AuditTargetType.TaxRate, id, {
    name,
    taxClassKey,
    taxZoneKey,
  });
  return reply.code(204).send();
}

export async function postTaxClass(
  request: FastifyRequest<{ Body: TaxClassBody & { key: string; name: string } }>,
  reply: FastifyReply,
) {
  const created = await createTaxClassForAdmin(request.body);
  await audit(request, AuditAction.TaxClassWrite, AuditTargetType.TaxClass, created.key, {
    kind: created.kind,
  });
  return reply.code(201).send({ id: created.id, key: created.key, name: created.name });
}

export async function patchTaxClass(
  request: FastifyRequest<{ Params: IdParams; Body: TaxClassBody }>,
  reply: FastifyReply,
) {
  const updated = await updateTaxClassForAdmin(request.params.id, request.body);
  await audit(request, AuditAction.TaxClassWrite, AuditTargetType.TaxClass, updated.key);
  return reply.code(200).send({ id: updated.id, key: updated.key, name: updated.name });
}

export async function getTaxZones(
  request: FastifyRequest<{ Querystring: PageRequest }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await listTaxZonesForAdmin(request.query));
}

export async function postTaxZone(
  request: FastifyRequest<{ Body: TaxZoneBody & { key: string; name: string } }>,
  reply: FastifyReply,
) {
  const created = await createTaxZoneForAdmin(request.body, zoneReach(request));
  await audit(request, AuditAction.TaxZoneWrite, AuditTargetType.TaxZone, created.key, {
    countryCodes: created.countryCodes,
  });
  return reply.code(201).send({ id: created.id, key: created.key, name: created.name });
}

export async function patchTaxZone(
  request: FastifyRequest<{ Params: IdParams; Body: TaxZoneBody }>,
  reply: FastifyReply,
) {
  const updated = await updateTaxZoneForAdmin(request.params.id, request.body, zoneReach(request));
  await audit(request, AuditAction.TaxZoneWrite, AuditTargetType.TaxZone, updated.key);
  return reply.code(200).send({ id: updated.id, key: updated.key, name: updated.name });
}

export async function getTaxRates(
  request: FastifyRequest<{ Querystring: { classKey?: string; zoneKey?: string } & PageRequest }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await listTaxRatesForAdmin(request.query));
}

export async function postTaxRate(
  request: FastifyRequest<{
    Body: TaxRateBody & { taxClassKey: string; taxZoneKey: string; name: string };
  }>,
  reply: FastifyReply,
) {
  const created = await createTaxRateForAdmin(request.body);
  await audit(request, AuditAction.TaxRateWrite, AuditTargetType.TaxRate, created.id, {
    taxClassKey: request.body.taxClassKey,
    taxZoneKey: request.body.taxZoneKey,
    validFrom: created.validFrom.toISOString(),
  });
  return reply.code(201).send({ id: created.id, name: created.name });
}

export async function patchTaxRate(
  request: FastifyRequest<{ Params: IdParams; Body: TaxRateBody }>,
  reply: FastifyReply,
) {
  const updated = await updateTaxRateForAdmin(request.params.id, request.body);
  await audit(request, AuditAction.TaxRateWrite, AuditTargetType.TaxRate, updated.id);
  return reply.code(200).send({ id: updated.id, name: updated.name });
}

/**
 * "Which rate would apply here, and why?" — the answer an admin needs before
 * trusting a configuration, and the same resolution the money paths use.
 */
/**
 * What the engine would charge here, and why (#953).
 *
 * ## It used to call one step of the chain and report it as the answer
 *
 * `resolveTaxRate` is one link: address → zone → rate. The engine's answer is
 * `resolveTaxContext`, which also reads the buyer's tax profile, the
 * place-of-supply rules and any exemption certificate, and produces a
 * `treatment` that can zero the whole thing. So for an intra-EU B2B sale to a
 * confirmed VAT id, an export, or an in-date certificate, this endpoint
 * reported the destination's standard rate and the invoice said 0%.
 *
 * It calls `resolveTaxContext` now — **the same function checkout calls**,
 * which is what makes the two unable to disagree rather than merely agreeing
 * today. Its acceptance criterion asks for exactly that.
 *
 * 🔴 And the RATE is resolved at the place of supply the context chose, not at
 * the address in the query. They differ for a digital supply, which is taxed
 * where the customer is — the fourth of the issue's four broken cases, and the
 * one that was "correct only when the address given happens to match".
 *
 * The response's `treatment`, `place` and `buyer` are the snapshot's own
 * projections, deliberately: `TaxSnapshot` is the frozen explanation stored on
 * the order, so a preview and the invoice it predicts describe themselves in
 * the same shape — and `buyer` is masked there already, so a VAT id cannot
 * arrive in this response by an oversight here.
 */
export async function getTaxResolution(
  request: FastifyRequest<{
    Querystring: {
      classKey?: string;
      country?: string;
      region?: string;
      postcode?: string;
      at?: string;
      userId?: string;
      supplyKind?: SupplyKind;
      typeKey?: string;
      ipCountry?: string;
      performedIn?: string;
    };
  }>,
  reply: FastifyReply,
) {
  const {
    classKey,
    country,
    region,
    postcode,
    at,
    userId,
    supplyKind,
    typeKey,
    ipCountry,
    performedIn,
  } = request.query;
  const when = at ? new Date(at) : undefined;
  // `new Date("garbage")` is an Invalid Date, which was passed on and failed far from here (F-506).
  if (when && Number.isNaN(when.getTime())) {
    throw new BadRequestError({ messageKey: "list.invalid_date", params: { param: "at" } });
  }
  // An unknown buyer was answered as a private customer (F-507): the preview would show a treatment
  // for somebody who does not exist.
  // 🔒 And another organisation's customer is answered as nobody is (#348): the
  // treatment says whether they are a business, where their VAT id is from and
  // that they hold an exemption, which is theirs and not every operator's.
  if (userId) {
    const reach = adminAccess(request.adminUser!, "tax.list");
    const known =
      (await findUserById(userId)) !== null &&
      (speaksForTheInstance(reach) || (await isPersonOf(userId, reach.organizationId)));
    if (!known) throw new NotFoundError({ messageKey: "user.not_found" });
  }
  const address = { countryCode: country, regionCode: region, postcode };

  // Both addresses, because the preview is given ONE and the basis decides
  // which it reads. Handing it to shipping alone would silently answer for a
  // `billing` basis shop from the origin fallback.
  const context = await resolveTaxContext({
    ...(typeKey ? { typeKey } : {}),
    ...(supplyKind ? { supplyKind } : {}),
    shipping: address,
    billing: address,
    // …and ONE item of evidence (#1317). Left to default, the two addresses
    // above were weighed as two items, and the preview reported the
    // two-matching rule met on the one thing it had been told. A second item
    // is its own parameter, as it is its own fact at checkout.
    evidence: {
      billingCountry: country ?? null,
      ...(ipCountry ? { ipCountry } : {}),
    },
    ...(performedIn ? { performedAt: { countryCode: performedIn.toUpperCase() } } : {}),
    ...(userId ? { userId } : {}),
    ...(classKey ? { classKeys: [classKey] } : {}),
    ...(when ? { at: when } : {}),
  });

  // 🔴 `context.ratesAddress`, not the address in the query and not
  // `place.address` either: a zero-rated INCLUSIVE sale is backed out at the
  // SELLER's rate, and the engine publishes which address it used precisely so
  // this second caller does not re-derive that condition. Only the rate's
  // metadata (id, name, validity) comes from here — the components below are
  // the engine's own, so the two numbers cannot be different numbers.
  const resolution = await resolveTaxRate({
    ...(classKey ? { classKey } : {}),
    address: context.ratesAddress,
    ...(when ? { at: when } : {}),
  });

  const components = context.rates[classKey ?? "default"] ?? context.rates["default"] ?? [];

  return reply.code(200).send({
    classKey: resolution.classKey,
    // The zone the sale is TAXED in, which for a backed-out sale is not the
    // zone the components came from. The engine already draws that distinction.
    zoneKey: context.zoneKey,
    zoneLevel: context.zoneLevel,
    rate: resolution.rate
      ? {
          id: resolution.rate.id,
          name: resolution.rate.name,
          components,
          validFrom: resolution.rate.validFrom.toISOString(),
          validTo: resolution.rate.validTo?.toISOString() ?? null,
        }
      : null,
    treatment: {
      ...context.snapshot.treatment,
      // Derived rather than stored: the snapshot carries the REASON, and a
      // boolean beside it would be a second place for the same fact to be
      // wrong. `zeroRated` is non-null exactly when the sale is taxable at 0%.
      zeroRated: context.treatment.zeroRated !== null,
    },
    place: context.snapshot.place,
    evidence: context.snapshot.evidence,
    behavior: context.behavior,
    supplyKind: context.snapshot.supplyKind,
    typeKey: typeKey ?? null,
    buyer: userId ? context.snapshot.buyer : null,
  });
}
