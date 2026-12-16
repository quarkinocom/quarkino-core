import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { prisma } from "../../helpers/db.js";
import { setFeature } from "../../helpers/features.js";
import {
  OFFLINE_PROVIDER_KEY,
  REDIRECT_PROVIDER_KEY,
  RELAY_PROVIDER_KEY,
  fixtureGateway,
} from "../../fixtures/payments/providers.js";
import {
  applyInvoiceMigration,
  clearInvoices,
  payableInvoicesModule,
} from "../../fixtures/modules/payable-invoices/module.js";

/**
 * Shared set-up for the payments endpoints (M81 T81.8).
 *
 * The instance every file here builds is the one AC15 names: the kernel, the
 * wallet, payments and a module that is not a shop, with NO `commerce`. So a
 * case that passes here passes without an order table being read, and a
 * payment for an order is held where the shop is composed
 * (`test/endpoint/admin/payment-review.test.ts`, and every checkout test).
 *
 * 🔴 The `payments` feature ships `defaultEnabled: false`, so `resetAll` turns
 * it on. A test that forgets gets a 404 from the feature gate that looks
 * exactly like the ownership 404 these files are about.
 */
export const MODULES = ["wallet", "payments", payableInvoicesModule] as const;

export const METHOD = {
  redirect: "pay_redirect",
  offline: "pay_transfer",
  relay: "pay_invoice",
} as const;

/** What `prisma migrate deploy` does for a project's own migration. */
export const prepareStorage = () => applyInvoiceMigration();

/** A clean instance: one currency, the feature on, one method of each shape. */
export async function resetAll(resetDatabase: () => Promise<void>): Promise<void> {
  await resetDatabase();
  await clearInvoices();
  fixtureGateway.reset();
  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
  });
  await setFeature("payments", true);
  await prisma.paymentMethod.createMany({
    data: [
      { key: METHOD.redirect, title: "Card (gateway)", providerKey: REDIRECT_PROVIDER_KEY },
      {
        key: METHOD.offline,
        title: "Bank transfer",
        providerKey: OFFLINE_PROVIDER_KEY,
        isOffline: true,
        description: "Pay to IBAN TEST-0001 and send the receipt.",
      },
      { key: METHOD.relay, title: "Messenger invoice", providerKey: RELAY_PROVIDER_KEY },
    ],
  });
}

export interface SessionBody {
  payment: {
    transactionId: string;
    trackingCode: string;
    status: string;
    amountMinor: number;
    currencyCode: string;
    method: { key: string; label: string };
    next: {
      kind: string;
      redirectUrl?: string;
      instructions?: string | null;
      reference?: string;
    };
  };
}

export function startPayment(
  app: FastifyInstance,
  cookie: string | undefined,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<LightMyRequestResponse> {
  return app.inject({
    method: "POST",
    url: "/me/payments",
    headers: { ...(cookie ? { cookie } : {}), ...headers },
    payload: body as never,
  });
}

/** Start a payment for an invoice and return its session; fails the test if it did not start. */
export async function started(
  app: FastifyInstance,
  cookie: string,
  invoiceId: string,
  methodKey: string,
): Promise<SessionBody["payment"]> {
  const res = await startPayment(app, cookie, {
    payable: { kind: "fixture_invoice", id: invoiceId },
    methodKey,
  });
  if (res.statusCode !== 201) {
    throw new Error(`the payment fixture did not start: ${res.statusCode} ${res.body}`);
  }
  return (res.json() as SessionBody).payment;
}

/** The gateway's reference of an attempt, as the ledger recorded it. */
export async function providerRefOf(transactionId: string): Promise<string> {
  const row = await prisma.paymentTransaction.findUniqueOrThrow({ where: { id: transactionId } });
  if (!row.providerRef) throw new Error("the attempt has no gateway reference");
  return row.providerRef;
}

/** A multipart upload of one small PNG, as a browser sends a receipt. */
export function uploadReceipt(
  app: FastifyInstance,
  cookie: string | undefined,
  transactionId: string,
  file: { filename?: string; contentType?: string; bytes?: Buffer } = {},
): Promise<LightMyRequestResponse> {
  const boundary = "----receipt-boundary";
  const bytes =
    file.bytes ??
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    );
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; ` +
      `filename="${file.filename ?? "receipt.png"}"\r\n` +
      `Content-Type: ${file.contentType ?? "image/png"}\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return app.inject({
    method: "POST",
    url: `/me/payments/${transactionId}/receipt/upload`,
    headers: {
      "content-type": `multipart/form-data; boundary=${boundary}`,
      ...(cookie ? { cookie } : {}),
    },
    payload: Buffer.concat([head, bytes, tail]),
  });
}

/** The calls `notify` received for one event, as `[payload, options]`. */
export function notifications(
  notify: { mock: { calls: unknown[][] } },
  event: string,
): { payload: Record<string, string>; options: Record<string, unknown> }[] {
  return notify.mock.calls
    .filter((call) => call[0] === event)
    .map((call) => ({
      payload: call[1] as Record<string, string>,
      options: (call[2] ?? {}) as Record<string, unknown>,
    }));
}
