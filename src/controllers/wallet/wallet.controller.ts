import type { FastifyReply, FastifyRequest } from "fastify";
import {
  adminAdjustWallet,
  adminCreateWallet,
  adminSetWalletStatus,
  backfillWalletsForAllUsers,
  getWalletDetailForAdmin,
  getWalletForCustomer,
  listWalletsForCustomer,
  listWalletsForStaff,
  walletTitle,
  type WalletDetail,
} from "../../services/wallet/wallet.service.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { transferBetweenWalletsForCustomer } from "../../services/wallet/wallet-transfer.service.js";
import {
  getStatementEntry,
  getStatementSummary,
  listStatementEntries,
  type StatementQuery,
  type StatementReader,
} from "../../services/wallet/wallet-statement.service.js";
import { entryKindOf, type WalletSummary } from "../../repositories/wallet/wallet.repository.js";
import { tellEntryReason } from "../../modules/wallet/public/entry-reasons.js";
import type { WalletDirection } from "../../generated/prisma/client.js";
import type { PageRequest } from "../../utils/pagination.js";
import { ValidationError } from "../../utils/app-error.js";
import { resolveAdminActors, unknownActor } from "../../services/actor/actor.js";
import { adminAccess } from "../../services/authz/admin-access.js";
import { assertSpeaksForTheInstance } from "../../services/authz/org-reach.js";

/**
 * Flatten a summary into the wire shape (settled/held/available alongside the row).
 * `locale` is the reader's: a wallet the system opened is called in it (#243).
 */
function toDto(summary: WalletSummary, locale: string) {
  const { wallet } = summary;
  return {
    id: wallet.id,
    code: wallet.code,
    title: walletTitle(wallet, locale),
    purpose: wallet.purpose,
    currencyCode: wallet.currencyCode,
    isDefault: wallet.isDefault,
    status: wallet.status,
    balanceMinor: wallet.balanceMinor,
    settledMinor: summary.settledMinor,
    heldMinor: summary.heldMinor,
    availableMinor: summary.availableMinor,
    // 🔴 #943. `balanceMinor` and `settledMinor` were both already on the wire,
    // so every reader could already see the disagreement and none was told it
    // was one. Publishing the comparison beside its operands is the whole fix;
    // withholding a conclusion whose premises are both present buys nothing.
    drifted: summary.drifted,
    driftMinor: summary.driftMinor,
  };
}

/**
 * The same wallets as staff read them: with why each is frozen (#348). A
 * customer's own page does not say; what an operator wrote is for colleagues.
 */
async function toStaffDtos(summaries: readonly WalletSummary[], locale: string) {
  const actors = await resolveAdminActors(summaries.map(({ wallet }) => wallet.frozenById));
  return summaries.map((summary) => {
    const { wallet } = summary;
    return {
      ...toDto(summary, locale),
      freeze: wallet.frozenAt
        ? {
            at: wallet.frozenAt.toISOString(),
            reason: wallet.frozenReason,
            by: wallet.frozenById
              ? (actors.get(wallet.frozenById) ?? unknownActor(wallet.frozenById))
              : null,
            depositId: wallet.frozenDepositId,
          }
        : null,
    };
  });
}

const toStaffDto = async (summary: WalletSummary, locale: string) =>
  (await toStaffDtos([summary], locale))[0]!;

function detailToDto(detail: WalletDetail, locale: string) {
  return {
    wallet: toDto(detail, locale),
    entries: detail.entries.map((e) => ({
      id: e.id,
      code: e.code,
      direction: e.direction,
      amountMinor: e.amountMinor,
      kind: entryKindOf(e),
      reason: tellEntryReason({ kind: entryKindOf(e), reason: e.reason }, locale),
      orderId: e.orderId,
      referenceType: e.referenceType,
      referenceId: e.referenceId,
      balanceAfterMinor: e.balanceAfterMinor,
      createdAt: e.createdAt.toISOString(),
    })),
    total: detail.total,
    page: detail.page,
    pageSize: detail.pageSize,
  };
}

function walletsToDto(
  result: {
    wallets: WalletSummary[];
    total: number;
    page: number;
    pageSize: number;
  },
  locale: string,
) {
  return {
    wallets: result.wallets.map((summary) => toDto(summary, locale)),
    total: result.total,
    page: result.page,
    pageSize: result.pageSize,
  };
}

/** GET /me/wallets — the customer's own wallets (auto-provisioned on read). */
export async function getMyWallets(
  request: FastifyRequest<{ Querystring: PageRequest }>,
  reply: FastifyReply,
) {
  return reply
    .header("cache-control", "no-store")
    .send(
      walletsToDto(
        await listWalletsForCustomer(request.user.userId, request.query, request.log),
        await resolveRequestLocale(request),
      ),
    );
}

/** GET /me/wallets/:id — one wallet the customer owns, with recent history. */
export async function getMyWallet(
  request: FastifyRequest<{ Params: { id: string }; Querystring: PageRequest }>,
  reply: FastifyReply,
) {
  const detail = await getWalletForCustomer(
    request.user.userId,
    request.params.id,
    request.query,
    request.log,
  );
  return reply
    .header("cache-control", "no-store")
    .send(detailToDto(detail, await resolveRequestLocale(request)));
}

/** POST /me/wallets/:id/transfers — move funds to another of the customer's wallets. */
export async function postWalletTransfer(
  request: FastifyRequest<{
    Params: { id: string };
    Body: { toWalletId: string; amountMinor: number };
  }>,
  reply: FastifyReply,
) {
  const view = await transferBetweenWalletsForCustomer(request.user.userId, {
    fromWalletId: request.params.id,
    toWalletId: request.body.toWalletId,
    amountMinor: request.body.amountMinor,
  });
  return reply.header("cache-control", "private, no-store").code(201).send(view);
}

/**
 * GET /admin/wallets — a customer's wallets, or everybody's, for staff. A wallet
 * is the instance's money, so everybody's are shown to whoever speaks for it.
 */
export async function adminGetUserWallets(
  request: FastifyRequest<{ Querystring: { userId?: string } & PageRequest }>,
  reply: FastifyReply,
) {
  if (request.query.userId === undefined) {
    assertSpeaksForTheInstance(
      adminAccess(request.adminUser!, "users.list"),
      "wallet.instance_only",
    );
  }
  const page = await listWalletsForStaff(request.query, request.log);
  const locale = await resolveRequestLocale(request);
  return reply.send({
    ...page,
    wallets: (await toStaffDtos(page.wallets, locale)).map((wallet, index) => ({
      ...wallet,
      userId: page.wallets[index]!.wallet.ownerUserId,
      user: page.wallets[index]!.user,
    })),
  });
}

/** POST /admin/wallets — open a named wallet for a customer. */
export async function adminPostCreateWallet(
  request: FastifyRequest<{
    Body: {
      ownerUserId: string;
      currencyCode: string;
      title: string;
      code?: string;
      purpose?: string | null;
      isDefault?: boolean;
    };
  }>,
  reply: FastifyReply,
) {
  const { summary, created } = await adminCreateWallet(
    {
      ownerUserId: request.body.ownerUserId,
      currencyCode: request.body.currencyCode,
      title: request.body.title,
      code: request.body.code,
      purpose: request.body.purpose ?? null,
      isDefault: request.body.isDefault ?? false,
    },
    request.user.userId,
    request.log,
  );
  // 201 for the wallet this call made, 200 for the one that was already there.
  return reply
    .code(created ? 201 : 200)
    .send({ wallet: await toStaffDto(summary, await resolveRequestLocale(request)) });
}

/** GET /admin/wallets/:id — one wallet with its recent history (admin view). */
export async function adminGetWallet(
  request: FastifyRequest<{ Params: { id: string }; Querystring: PageRequest }>,
  reply: FastifyReply,
) {
  const locale = await resolveRequestLocale(request);
  const detail = await getWalletDetailForAdmin(request.params.id, request.query, request.log);
  return reply.send({ ...detailToDto(detail, locale), wallet: await toStaffDto(detail, locale) });
}

/** POST /admin/wallets/:id/status — freeze or reactivate a wallet. */
export async function adminPostWalletStatus(
  request: FastifyRequest<{
    Params: { id: string };
    Body: { status: "ACTIVE" | "FROZEN"; reason?: string };
  }>,
  reply: FastifyReply,
) {
  const summary = await adminSetWalletStatus(
    request.params.id,
    request.body.status,
    request.user.userId,
    request.log,
    request.body.reason,
  );
  return reply.send({ wallet: await toStaffDto(summary, await resolveRequestLocale(request)) });
}

/** POST /admin/wallets/backfill — provision auto-wallets for all existing users. */
export async function adminPostWalletBackfill(request: FastifyRequest, reply: FastifyReply) {
  const result = await backfillWalletsForAllUsers(request.user.userId, request.log);
  return reply.send(result);
}

/** POST /admin/wallets/:id/adjust — credit or debit with a mandatory reason. */
export async function adminPostWalletAdjust(
  request: FastifyRequest<{
    Params: { id: string };
    Body: {
      direction: WalletDirection;
      amountMinor: number;
      reason: string;
      idempotencyKey?: string;
    };
  }>,
  reply: FastifyReply,
) {
  // The header and the body's own key are one key, said twice: they may both
  // be sent, and then they must agree (#132). Either one alone is the ledger's
  // key, so a repeat is refused by the ledger as well as answered by the store.
  const header = request.headers["idempotency-key"];
  const sentInHeader = typeof header === "string" ? header : undefined;
  const sentInBody = request.body.idempotencyKey;
  if (sentInHeader !== undefined && sentInBody !== undefined && sentInHeader !== sentInBody) {
    throw new ValidationError(
      { idempotencyKey: "wallet.idempotency_key_mismatch" },
      { messageKey: "wallet.idempotency_key_mismatch" },
    );
  }
  const summary = await adminAdjustWallet(
    {
      walletId: request.params.id,
      direction: request.body.direction,
      amountMinor: request.body.amountMinor,
      reason: request.body.reason,
      adminId: request.user.userId,
      idempotencyKey: sentInBody ?? sentInHeader ?? null,
    },
    request.log,
  );
  return reply.send({ wallet: await toStaffDto(summary, await resolveRequestLocale(request)) });
}

/* ── The statement (M80 T80.4): the same three reads at both doors ─────────── */

/*
 * Each read is one service function, called here by the person whose wallet it
 * is and below by staff; the two handlers differ in the reader they name and in
 * nothing else. They are written out rather than produced by a helper because
 * the rules that read this tree (which statuses a handler can throw, whether a
 * nested path reads its parent) read handlers by name.
 */

type StatementRange = { from?: string; to?: string };
type EntriesRequest = FastifyRequest<{ Params: { id: string }; Querystring: StatementQuery }>;
type EntryRequest = FastifyRequest<{ Params: { id: string; entryId: string } }>;
type SummaryRequest = FastifyRequest<{ Params: { id: string }; Querystring: StatementRange }>;

const STAFF: StatementReader = { staff: true };

/** GET /me/wallets/:id/entries — the customer's statement, by cursor. */
export async function getMyWalletEntries(request: EntriesRequest, reply: FastifyReply) {
  const page = await listStatementEntries(
    { userId: request.user.userId },
    request.params.id,
    request.query,
    await resolveRequestLocale(request),
  );
  return reply.header("cache-control", "no-store").send(page);
}

/** GET /me/wallets/:id/entries/:entryId — one entry of the customer's wallet. */
export async function getMyWalletEntry(request: EntryRequest, reply: FastifyReply) {
  const entry = await getStatementEntry(
    { userId: request.user.userId },
    request.params.id,
    request.params.entryId,
    await resolveRequestLocale(request),
  );
  return reply.header("cache-control", "no-store").send({ entry });
}

/** GET /me/wallets/:id/summary — what a range of the customer's statement adds up to. */
export async function getMyWalletSummary(request: SummaryRequest, reply: FastifyReply) {
  const summary = await getStatementSummary(
    { userId: request.user.userId },
    request.params.id,
    request.query,
  );
  return reply.header("cache-control", "no-store").send(summary);
}

/** GET /admin/wallets/:id/entries — any wallet's statement, for staff. */
export async function adminGetWalletEntries(request: EntriesRequest, reply: FastifyReply) {
  const page = await listStatementEntries(
    STAFF,
    request.params.id,
    request.query,
    await resolveRequestLocale(request),
  );
  return reply.header("cache-control", "no-store").send(page);
}

/** GET /admin/wallets/:id/entries/:entryId — one entry of any wallet, for staff. */
export async function adminGetWalletEntry(request: EntryRequest, reply: FastifyReply) {
  const entry = await getStatementEntry(
    STAFF,
    request.params.id,
    request.params.entryId,
    await resolveRequestLocale(request),
  );
  return reply.header("cache-control", "no-store").send({ entry });
}

/** GET /admin/wallets/:id/summary — what a range of any wallet's statement adds up to. */
export async function adminGetWalletSummary(request: SummaryRequest, reply: FastifyReply) {
  const summary = await getStatementSummary(STAFF, request.params.id, request.query);
  return reply.header("cache-control", "no-store").send(summary);
}
