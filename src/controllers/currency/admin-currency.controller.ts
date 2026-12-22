import type { FastifyReply, FastifyRequest } from "fastify";
import {
  createCurrencyForAdmin,
  createRateForAdmin,
  getCurrencyForAdmin,
  listCurrenciesForAdmin,
  listRatesForAdmin,
  updateCurrencyForAdmin,
  type CurrencyWriteBody,
  type RateWriteBody,
} from "../../services/currency/currency-admin.service.js";
import { AuditAction, AuditTargetType, recordAudit } from "../../services/audit/audit.service.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import type { PageRequest } from "../../utils/pagination.js";

/**
 * Currency + exchange-rate administration (M29 T29.5). Every mutation is
 * audited with what actually changed, and there is no delete: a currency an old
 * order is denominated in must stay readable forever, so it is deactivated.
 */

type CodeParams = { code: string };

/** The fields besides the two flags that an edit may change and an audit row records. */
const CHANGE_TRACKED = [
  "name",
  "symbol",
  "minorUnit",
  "symbolPosition",
  "decimalSeparator",
  "thousandSeparator",
  "roundingMode",
  "sortOrder",
] as const;

function changedFields<T extends object>(
  before: T,
  after: T,
  keys: readonly (keyof T & string)[],
): Record<string, { from: unknown; to: unknown }> {
  const out: Record<string, { from: unknown; to: unknown }> = {};
  for (const key of keys) {
    if (before[key] !== after[key])
      out[key] = { from: before[key] ?? null, to: after[key] ?? null };
  }
  return out;
}

export async function getCurrencies(
  request: FastifyRequest<{ Querystring: PageRequest }>,
  reply: FastifyReply,
) {
  const locale = await resolveRequestLocale(request);
  return reply.code(200).send(await listCurrenciesForAdmin(request.query, locale));
}

export async function getCurrency(
  request: FastifyRequest<{ Params: CodeParams }>,
  reply: FastifyReply,
) {
  const locale = await resolveRequestLocale(request);
  return reply.code(200).send(await getCurrencyForAdmin(request.params.code, locale));
}

export async function postCurrency(
  request: FastifyRequest<{
    Body: CurrencyWriteBody & { code: string; name: string; symbol: string };
  }>,
  reply: FastifyReply,
) {
  const { code, ...body } = request.body;
  const locale = await resolveRequestLocale(request);
  const currency = await createCurrencyForAdmin(code, body, locale);
  await recordAudit(
    {
      actorId: request.user.userId,
      action: AuditAction.CurrencyCreate,
      targetType: AuditTargetType.Currency,
      targetId: currency.code,
      metadata: { minorUnit: currency.minorUnit, isDefault: currency.isDefault },
    },
    request.log,
  );
  return reply.code(201).send(currency);
}

export async function patchCurrency(
  request: FastifyRequest<{ Params: CodeParams; Body: CurrencyWriteBody }>,
  reply: FastifyReply,
) {
  const locale = await resolveRequestLocale(request);
  const before = await getCurrencyForAdmin(request.params.code, locale);
  const currency = await updateCurrencyForAdmin(request.params.code, request.body, locale);
  await recordAudit(
    {
      actorId: request.user.userId,
      action: AuditAction.CurrencyUpdate,
      targetType: AuditTargetType.Currency,
      targetId: currency.code,
      metadata: {
        // The two flags whose flip actually changes behaviour elsewhere.
        isActive: { from: before.isActive, to: currency.isActive },
        isDefault: { from: before.isDefault, to: currency.isDefault },
        // And every other field the edit changed, from and to (F-629): an edit
        // of the symbol or the rounding left a row that said nothing changed.
        ...changedFields(before, currency, CHANGE_TRACKED),
      },
    },
    request.log,
  );
  return reply.code(200).send(currency);
}

export async function getRates(
  request: FastifyRequest<{ Params: CodeParams; Querystring: { to?: string } & PageRequest }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(await listRatesForAdmin(request.params.code, request.query.to, request.query));
}

export async function postRate(
  request: FastifyRequest<{ Params: CodeParams; Body: RateWriteBody }>,
  reply: FastifyReply,
) {
  const rate = await createRateForAdmin(request.params.code, request.body);
  await recordAudit(
    {
      actorId: request.user.userId,
      action: AuditAction.ExchangeRateCreate,
      targetType: AuditTargetType.ExchangeRate,
      targetId: `${rate.fromCode}:${rate.toCode}`,
      metadata: { rate: rate.rate.toString(), effectiveAt: rate.effectiveAt.toISOString() },
    },
    request.log,
  );
  return reply.code(201).send({
    id: rate.id,
    fromCode: rate.fromCode,
    toCode: rate.toCode,
    rate: rate.rate.toString(),
    effectiveAt: rate.effectiveAt.toISOString(),
    source: rate.source,
  });
}
