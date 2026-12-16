import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { prisma } from "../../helpers/db.js";
import { giveSystemRole } from "../../helpers/actors.js";

/**
 * Shared fixtures for the wallet & tax-profile bundle (M30 T30.19).
 *
 * Local to the area rather than in `test/helpers/`, which a lane session may
 * not touch: a harness change mid-round invalidates every other lane's results
 * (`parallel-sessions` rule 3).
 *
 * 🔴 The `wallet` feature ships `defaultEnabled: false`, so EVERY fixture here
 * has to turn it on. A test that forgets gets a 404 from the feature gate that
 * looks exactly like the owner-scoped 404 the ownership scenarios are for —
 * which is the one confusion this whole area invites.
 */

export interface WalletDto {
  id: string;
  code: string;
  title: string;
  purpose: string | null;
  currencyCode: string;
  isDefault: boolean;
  status: string;
  balanceMinor: number;
  settledMinor: number;
  heldMinor: number;
  availableMinor: number;
  /** #943 — whether the counter and the ledger disagree, and by how much. */
  drifted: boolean;
  driftMinor: number;
}

export interface WalletListBody {
  wallets: WalletDto[];
  total: number;
  page: number;
  pageSize: number;
}

export interface WalletDetailBody {
  wallet: WalletDto;
  entries: {
    id: string;
    direction: string;
    amountMinor: number;
    kind: string;
    reason: string | null;
    orderId: string | null;
    createdAt: string;
  }[];
  total: number;
  page: number;
  pageSize: number;
}

/** The instance currency every wallet is denominated in. */
export async function seedCurrency(code = "EUR", isDefault = true): Promise<void> {
  await prisma.currency.create({
    data: { code, name: code, symbol: code === "EUR" ? "€" : "$", minorUnit: 2, isDefault },
  });
}

/** 🔴 `wallet` is off by default — nothing in this area works without this. */
export { setFeature } from "../../helpers/features.js";

export interface Customer {
  id: string;
  cookie: string;
}

export async function makeCustomer(app: FastifyInstance, email: string): Promise<Customer> {
  const user = await prisma.user.create({ data: { email } });
  return { id: user.id, cookie: `access_token=${app.jwt.sign({ userId: user.id })}` };
}

export async function makeAdmin(app: FastifyInstance, email = "root@example.com") {
  const user = await prisma.user.create({ data: { email, role: "ADMIN" } });
  await giveSystemRole(user.id, "super_admin");
  return { id: user.id, cookie: `access_token=${app.jwt.sign({ userId: user.id })}` };
}

/**
 * Provisions the customer's default wallet by reading the list, which is how
 * the product does it — wallets are auto-provisioned on read, so creating one
 * straight through Prisma would build a shape the application never produces.
 */
export async function provisionWallet(
  app: FastifyInstance,
  customer: Customer,
): Promise<WalletDto> {
  const res = await app.inject({
    method: "GET",
    url: "/me/wallets",
    headers: { cookie: customer.cookie },
  });
  const body = res.json() as WalletListBody;
  const wallet = body.wallets[0];
  if (!wallet)
    throw new Error(`no wallet provisioned for ${customer.id}: ${res.body.slice(0, 200)}`);
  return wallet;
}

/** Credits a wallet through the audited admin door, the only way to mint credit. */
export async function creditWallet(
  app: FastifyInstance,
  adminCookie: string,
  walletId: string,
  amountMinor: number,
  reason = "test credit",
): Promise<LightMyRequestResponse> {
  return app.inject({
    method: "POST",
    url: `/admin/wallets/${walletId}/adjust`,
    headers: { cookie: adminCookie },
    payload: { direction: "CREDIT", amountMinor, reason },
  });
}
