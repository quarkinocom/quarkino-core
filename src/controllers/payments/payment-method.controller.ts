import type { FastifyReply, FastifyRequest } from "fastify";
import {
  createPaymentMethodAdmin,
  getPaymentMethodAdmin,
  listCheckoutPaymentMethods,
  listPaymentMethodsAdmin,
  restorePaymentMethodAdmin,
  trashPaymentMethodAdmin,
  updatePaymentMethodAdmin,
  type PaymentMethodDTO,
  type PaymentMethodInput,
} from "../../services/payments/payment-method.service.js";
import {
  listPaymentProviders,
  type PaymentProviderField,
} from "../../services/payments/providers/index.js";
import { resolveMessage } from "../../i18n/message-catalog.js";
import { providerRefunds } from "../../services/payments/payment-provider.service.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import {
  AuditAction,
  AuditTargetType,
  recordAudit,
  type AuditActionValue,
} from "../../services/audit/audit.service.js";
import { getDefaultCurrency } from "../../services/currency/currency.service.js";
import type { PageRequest } from "../../utils/pagination.js";

/** Dates → ISO so the response schema (date-time) serialises cleanly. */
function toWire(m: PaymentMethodDTO) {
  return {
    ...m,
    createdAt: m.createdAt.toISOString(),
    updatedAt: m.updatedAt.toISOString(),
    deletedAt: m.deletedAt ? m.deletedAt.toISOString() : null,
  };
}

/**
 * The fields of a method an edit can move, by NAME. Credentials are not among
 * them: they are write-only, so a before/after comparison has nothing to read,
 * and they are reported by the one fact the audit may hold (below).
 */
const COMPARED_FIELDS = [
  "key",
  "title",
  "displayTitle",
  "description",
  "providerKey",
  "isOffline",
  "enabled",
  "currencyCodes",
  "logoAssetId",
  "settings",
  "sortOrder",
] as const satisfies readonly (keyof PaymentMethodDTO)[];

/** Whether the request replaced a credential (an empty value keeps the stored one). */
const replacesCredentials = (credentials: Record<string, string> | undefined): boolean =>
  Object.values(credentials ?? {}).some((value) => value !== "");

/**
 * One audit row for a write on a payment method (#1468). `fields` are names
 * only, `credentials` appearing among them when a secret was replaced: the row
 * never carries a value, masked or not, nor which credential fields exist.
 */
function audit(
  request: FastifyRequest,
  action: AuditActionValue,
  method: PaymentMethodDTO,
  fields?: string[],
) {
  return recordAudit(
    {
      actorId: request.user.userId,
      action,
      targetType: AuditTargetType.PaymentMethod,
      targetId: method.id,
      metadata: { key: method.key, providerKey: method.providerKey, ...(fields ? { fields } : {}) },
    },
    request.log,
  );
}

/**
 * The installed providers, with what a method of each holds (#157), labelled
 * in the request's language: the panel builds a gateway's form from this, as
 * it builds a carrier's from the shipping descriptors.
 */
function providerList(locale: string) {
  const t = (key: string) => resolveMessage(key, locale, { fallback: key });
  const describe = (fields: readonly PaymentProviderField[] | undefined) =>
    fields
      ? fields.map((f) => ({
          key: f.key,
          labelKey: f.labelKey,
          label: t(f.labelKey),
          required: f.required,
          type: f.type,
        }))
      : null;
  return listPaymentProviders().map((p) => {
    const labelKey = p.labelKey ?? `payment.provider.${p.key}`;
    // Both words are the reader's (#212): `label` was the code's English, and a
    // list that showed it was the one English column of a Persian screen.
    const label = resolveMessage(labelKey, locale, { fallback: p.label });
    return {
      key: p.key,
      label,
      labelKey,
      localizedLabel: label,
      credentialFields: describe(p.credentialFields),
      settingFields: describe(p.settingFields),
      registrations: p.registrations ? [...p.registrations] : null,
      supportsRefund: providerRefunds(p),
    };
  });
}

export async function adminListPaymentMethods(
  request: FastifyRequest<{ Querystring: { offline?: boolean; trashed?: boolean } & PageRequest }>,
  reply: FastifyReply,
) {
  const { methods, ...meta } = await listPaymentMethodsAdmin(request.query);
  // `providers` is the registry of installed payment providers — bounded by the
  // build, not by data, so it is never paginated alongside the methods.
  return reply.send({
    methods: methods.map(toWire),
    providers: providerList(await resolveRequestLocale(request)),
    ...meta,
  });
}

export async function adminGetPaymentMethod(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply.send({ method: toWire(await getPaymentMethodAdmin(request.params.id)) });
}

export async function adminCreatePaymentMethod(
  request: FastifyRequest<{
    Body: PaymentMethodInput & { key: string; title: string; providerKey: string };
  }>,
  reply: FastifyReply,
) {
  const method = await createPaymentMethodAdmin(request.body);
  await audit(request, AuditAction.PaymentMethodCreate, method, [
    ...Object.keys(request.body).filter((field) => field !== "credentials"),
    ...(replacesCredentials(request.body.credentials) ? ["credentials"] : []),
  ]);
  return reply.code(201).send({ method: toWire(method) });
}

export async function adminUpdatePaymentMethod(
  request: FastifyRequest<{ Params: { id: string }; Body: PaymentMethodInput }>,
  reply: FastifyReply,
) {
  const before = await getPaymentMethodAdmin(request.params.id);
  const method = await updatePaymentMethodAdmin(request.params.id, request.body);
  await audit(request, AuditAction.PaymentMethodUpdate, method, [
    ...COMPARED_FIELDS.filter(
      (field) => JSON.stringify(before[field]) !== JSON.stringify(method[field]),
    ),
    ...(replacesCredentials(request.body.credentials) ? ["credentials"] : []),
  ]);
  return reply.send({ method: toWire(method) });
}

export async function adminTrashPaymentMethod(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const method = await trashPaymentMethodAdmin(request.params.id);
  await audit(request, AuditAction.PaymentMethodTrash, method);
  return reply.send({ method: toWire(method) });
}

export async function adminRestorePaymentMethod(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const method = await restorePaymentMethodAdmin(request.params.id);
  await audit(request, AuditAction.PaymentMethodRestore, method);
  return reply.send({ method: toWire(method) });
}

/** Public: the enabled payment methods a checkout may offer for a currency. */
export async function getCheckoutPaymentMethods(
  request: FastifyRequest<{ Querystring: { currency?: string } }>,
  reply: FastifyReply,
) {
  const currency =
    request.query.currency ?? (await getDefaultCurrency().catch(() => null))?.code ?? "EUR";
  const methods = await listCheckoutPaymentMethods(currency);
  return reply.header("cache-control", "no-store").send({ methods });
}
