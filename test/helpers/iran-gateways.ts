import { expect, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * What every Iranian gateway's test does the same way (#157): an instance of
 * the wallet and payments, a payment method configured as an operator would
 * from the panel, a wallet top-up started through the real route with the
 * real provider, and the gateway itself stubbed at `fetch`.
 *
 * Stubbed at the transport, never at the provider, for the reason the ZarinPal
 * return test gives: the thing under test is that the provider asks the
 * gateway rather than believing the browser, and a stubbed provider would
 * assert that by construction.
 *
 * A test file still declares its own `vi.mock`s (they are hoisted per file).
 */

export interface GatewayReply {
  status?: number;
  /** A JSON body; a string is sent as it is (SOAP, a bare number). */
  body?: unknown;
  /** The gateway does not answer: the call times out. */
  timeout?: true;
}

export interface GatewayCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
  /** The body as JSON, where it is. */
  json: Record<string, unknown> | null;
}

/** Queue the gateway's answers, in order; the last repeats. Returns the calls made. */
export function gatewaySays(...replies: GatewayReply[]): GatewayCall[] {
  const calls: GatewayCall[] = [];
  let i = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (url: string, init: { method?: string; headers?: Record<string, string>; body?: string }) => {
        const body = init.body ?? "";
        let json: Record<string, unknown> | null;
        try {
          json = JSON.parse(body) as Record<string, unknown>;
        } catch {
          json = null;
        }
        calls.push({ url, method: init.method ?? "GET", headers: init.headers ?? {}, body, json });
        const reply = replies[Math.min(i++, replies.length - 1)] ?? {};
        if (reply.timeout) {
          return Promise.reject(Object.assign(new Error("timed out"), { name: "TimeoutError" }));
        }
        const text = typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body ?? {});
        return Promise.resolve(new Response(text, { status: reply.status ?? 200 }));
      },
    ),
  );
  return calls;
}

interface Deps {
  prisma: typeof import("./db.js").prisma;
  asUser: typeof import("./actors.js").asUser;
}

async function deps(): Promise<Deps> {
  return {
    prisma: (await import("./db.js")).prisma,
    asUser: (await import("./actors.js")).asUser,
  };
}

/** The base currency and the wallet feature, as an Iranian instance has them. */
export async function iranianInstance(currency: "IRR" | "IRT" = "IRR"): Promise<void> {
  const { prisma } = await deps();
  await prisma.currency.create({
    data: {
      code: currency,
      name: currency === "IRR" ? "Iranian Rial" : "Iranian Toman",
      symbol: currency,
      minorUnit: 0,
      isDefault: true,
    },
  });
  const { bustCurrencyConfigCache } = await import("../../src/lib/cache/currency-cache.js");
  await bustCurrencyConfigCache();
  for (const key of ["wallet", "payments"]) {
    await prisma.featureFlag.upsert({
      where: { key },
      update: { enabled: true },
      create: { key, enabled: true },
    });
  }
  const { bustFeatureStatesCache } = await import("../../src/lib/cache/feature-flags-cache.js");
  await bustFeatureStatesCache();
}

/** A method of this provider, configured as the panel would: credentials through the secret box. */
export async function configureGateway(
  providerKey: string,
  credentials: Record<string, string>,
  settings: Record<string, unknown> = {},
): Promise<void> {
  const { createPaymentMethodAdmin } =
    await import("../../src/services/payments/payment-method.service.js");
  await createPaymentMethodAdmin({
    key: providerKey,
    title: providerKey,
    providerKey,
    credentials,
    settings,
  });
}

export interface StartedDeposit {
  walletId: string;
  transactionId: string;
  providerRef: string;
  redirectUrl: string;
  /** The payer's session, as `headers: { cookie }` takes it. */
  cookie: string;
}

/** A top-up of `amountMinor` paid through this provider's method, started through the real route. */
export async function startDeposit(
  app: FastifyInstance,
  providerKey: string,
  amountMinor: number,
): Promise<StartedDeposit> {
  const { prisma, asUser } = await deps();
  const { provisionAccount } = await import("../../src/services/auth/account-points.js");
  const user = await asUser(app);
  await provisionAccount({ userId: user.id });
  const wallet = await prisma.wallet.findFirstOrThrow({ where: { ownerUserId: user.id } });
  const res = await app.inject({
    method: "POST",
    url: `/me/wallets/${wallet.id}/deposits`,
    headers: { cookie: user.cookie },
    payload: { amountMinor, methodKey: providerKey },
  });
  expect(res.statusCode, res.body.slice(0, 400)).toBe(201);
  const transaction = await prisma.paymentTransaction.findFirstOrThrow({
    where: { relatedType: "wallet_deposit", providerKey },
    orderBy: { createdAt: "desc" },
  });
  const next = (res.json() as { payment?: { next?: { redirectUrl?: string } } }).payment?.next;
  return {
    walletId: wallet.id,
    transactionId: transaction.id,
    providerRef: transaction.providerRef ?? "",
    redirectUrl: next?.redirectUrl ?? "",
    cookie: user.cookie,
  };
}

/** A top-up the gateway may refuse: the raw answer of the deposit route. */
export async function tryDeposit(app: FastifyInstance, providerKey: string, amountMinor: number) {
  const { prisma, asUser } = await deps();
  const { provisionAccount } = await import("../../src/services/auth/account-points.js");
  const user = await asUser(app);
  await provisionAccount({ userId: user.id });
  const wallet = await prisma.wallet.findFirstOrThrow({ where: { ownerUserId: user.id } });
  return app.inject({
    method: "POST",
    url: `/me/wallets/${wallet.id}/deposits`,
    headers: { cookie: user.cookie },
    payload: { amountMinor, methodKey: providerKey },
  });
}

/**
 * The answer where the instance's own setup made the gateway refuse, and what
 * it leaves: no payment exists there, so the deposit and its attempt are closed.
 */
export async function expectNotSetUp(res: {
  statusCode: number;
  body: string;
  json(): unknown;
}): Promise<void> {
  expect(res.statusCode, res.body).toBe(422);
  expect(res.json()).toMatchObject({ error: { key: "payments.method_unavailable" } });
  expect(await depositAndAttempt()).toEqual({ deposits: ["FAILED"], attempts: ["FAILED"] });
}

/** The status of every deposit and of every attempt there is. */
export async function depositAndAttempt() {
  const { prisma } = await deps();
  const status = { select: { status: true } } as const;
  return {
    deposits: (await prisma.walletDeposit.findMany(status)).map((row) => row.status),
    attempts: (await prisma.paymentTransaction.findMany(status)).map((row) => row.status),
  };
}

/** The browser coming back by GET. */
export function returnByGet(
  app: FastifyInstance,
  providerKey: string,
  query: Record<string, string>,
) {
  return app.inject({
    method: "GET",
    url: `/payments/return/${providerKey}?${new URLSearchParams(query).toString()}`,
  });
}

/** The browser coming back with the gateway's auto-submitted form, from the gateway's origin. */
export function returnByPost(
  app: FastifyInstance,
  providerKey: string,
  form: Record<string, string>,
  query: Record<string, string> = {},
) {
  const search = new URLSearchParams(query).toString();
  return app.inject({
    method: "POST",
    url: `/payments/return/${providerKey}${search ? `?${search}` : ""}`,
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      origin: "https://bank.example",
      cookie: "access_token=not-read",
    },
    payload: new URLSearchParams(form).toString(),
  });
}

/** `paid`, `failed` or `cancelled`: what the result page was told. */
export function resultOf(res: { statusCode: number; headers: Record<string, unknown> }): string {
  expect(res.statusCode).toBe(303);
  return new URL(String(res.headers["location"])).searchParams.get("status") ?? "";
}

export async function attemptStatus(transactionId: string): Promise<string> {
  const { prisma } = await deps();
  return (await prisma.paymentTransaction.findUniqueOrThrow({ where: { id: transactionId } }))
    .status;
}

export async function balanceOf(walletId: string): Promise<number> {
  const { prisma } = await deps();
  return (await prisma.wallet.findUniqueOrThrow({ where: { id: walletId } })).balanceMinor;
}
