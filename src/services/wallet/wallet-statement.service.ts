import type { Wallet, WalletLedgerEntry } from "../../generated/prisma/client.js";
import { storedKind, walletEntryKind } from "../../modules/wallet/public/entry-kinds.js";
import { tellEntryReason } from "../../modules/wallet/public/entry-reasons.js";
import {
  entryKindOf,
  findWalletById,
  findWalletEntry,
  listWalletEntriesAfter,
  summariseWalletEntries,
  type WalletKindTotal,
} from "../../repositories/wallet/wallet.repository.js";
import { BadRequestError, NotFoundError } from "../../utils/app-error.js";
import {
  cursorPage,
  cursorWhere,
  resolveCursor,
  type CursorPage,
  type CursorRequest,
} from "../../utils/cursor.js";

/**
 * A wallet's statement, as a client reads it (M80 T80.4): the entries by
 * cursor, one entry in full, and what a range adds up to.
 *
 * Each read is made twice, once for the person whose wallet it is and once for
 * staff, and the two differ in one thing: who may open the wallet. So that is
 * the one thing a caller passes, and everything after it is shared. A wallet
 * that is somebody else's is `wallet.not_found`, the answer a wallet that does
 * not exist gets, so a guessed id learns nothing.
 */

/** The list every statement cursor is signed for: one of one list cannot be replayed on another. */
const STATEMENT_LIST = "wallet.entries";

/** Whose read it is: a person's own wallet, or any wallet for staff. */
export type StatementReader = { userId: string } | { staff: true };

export interface StatementEntry {
  id: string;
  code: number | null;
  kind: string;
  direction: "CREDIT" | "DEBIT";
  amountMinor: number;
  balanceAfterMinor: number | null;
  currencyCode: string;
  createdAt: string;
  /** `label` is how a person names the record (an order's number), where its kind can say. */
  reference: { type: string; id: string; label?: string } | null;
  /** The system's own words in the reader's language, a person's as they wrote them. */
  reason: string | null;
}

export interface StatementQuery extends CursorRequest {
  kind?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
}

export interface StatementSummary {
  walletId: string;
  currencyCode: string;
  from: string | null;
  to: string | null;
  openingMinor: number;
  closingMinor: number;
  kinds: WalletKindTotal[];
}

async function readableWallet(reader: StatementReader, walletId: string): Promise<Wallet> {
  const wallet = await findWalletById(walletId);
  if (!wallet || ("userId" in reader && wallet.ownerUserId !== reader.userId)) {
    throw new NotFoundError({ messageKey: "wallet.not_found" });
  }
  return wallet;
}

/** The label of each entry's reference, keyed `kind/type/id`, asked once per kind and type. */
type ReferenceLabels = ReadonlyMap<string, string>;
const labelKey = (kind: string, type: string, id: string) => `${kind}/${type}/${id}`;

/**
 * What each entry's reference is called, from the kind that wrote it (an
 * order's number). One lookup per kind and reference type on the page; a kind
 * that names nothing, or a record that is gone, leaves the reference as it was.
 */
async function referenceLabelsOf(entries: readonly WalletLedgerEntry[]): Promise<ReferenceLabels> {
  const groups = new Map<string, { kind: string; type: string; ids: Set<string> }>();
  for (const entry of entries) {
    if (!entry.referenceType || !entry.referenceId) continue;
    const kind = entryKindOf(entry);
    const group = `${kind}/${entry.referenceType}`;
    const found = groups.get(group) ?? { kind, type: entry.referenceType, ids: new Set() };
    found.ids.add(entry.referenceId);
    groups.set(group, found);
  }
  const labels = new Map<string, string>();
  for (const { kind, type, ids } of groups.values()) {
    const named = walletEntryKind(kind)?.referenceLabels;
    if (!named) continue;
    for (const [id, label] of await named(type, [...ids])) {
      labels.set(labelKey(kind, type, id), label);
    }
  }
  return labels;
}

function toEntry(
  wallet: Wallet,
  entry: WalletLedgerEntry,
  labels: ReferenceLabels,
  locale: string,
): StatementEntry {
  const label =
    entry.referenceType && entry.referenceId
      ? labels.get(labelKey(entryKindOf(entry), entry.referenceType, entry.referenceId))
      : undefined;
  return {
    id: entry.id,
    code: entry.code,
    kind: entryKindOf(entry),
    direction: entry.direction,
    amountMinor: entry.amountMinor,
    balanceAfterMinor: entry.balanceAfterMinor,
    currencyCode: wallet.currencyCode,
    createdAt: entry.createdAt.toISOString(),
    reference:
      entry.referenceType && entry.referenceId
        ? {
            type: entry.referenceType,
            id: entry.referenceId,
            ...(label !== undefined ? { label } : {}),
          }
        : null,
    reason: tellEntryReason({ kind: entryKindOf(entry), reason: entry.reason }, locale),
  };
}

/** The instants a range lies between. One that ends before it begins is the caller's mistake. */
function rangeOf(query: { from?: string | undefined; to?: string | undefined }): {
  from?: Date;
  to?: Date;
} {
  const from = query.from === undefined ? undefined : new Date(query.from);
  const to = query.to === undefined ? undefined : new Date(query.to);
  if (from && to && from.getTime() > to.getTime()) {
    throw new BadRequestError({ messageKey: "wallet.invalid_range" });
  }
  return { ...(from ? { from } : {}), ...(to ? { to } : {}) };
}

/**
 * The kind a statement is narrowed to, in its stored form. A kind nobody
 * declared is refused: an empty list would tell a client its spelling was
 * right and there was nothing to show.
 */
function kindOf(kind: string | undefined): string | undefined {
  if (kind === undefined) return undefined;
  const stored = storedKind(kind);
  if (!walletEntryKind(stored)) {
    throw new BadRequestError({ messageKey: "wallet.unknown_kind", params: { kind: stored } });
  }
  return stored;
}

export async function listStatementEntries(
  reader: StatementReader,
  walletId: string,
  query: StatementQuery,
  locale: string,
): Promise<CursorPage<StatementEntry>> {
  const wallet = await readableWallet(reader, walletId);
  const kind = kindOf(query.kind);
  const range = rangeOf(query);
  const resolved = resolveCursor(STATEMENT_LIST, query);
  const rows = await listWalletEntriesAfter(wallet.id, {
    filter: { kind, ...range },
    after: cursorWhere(resolved.after, { key: "code", date: false }),
    take: resolved.take,
  });
  const page = cursorPage(STATEMENT_LIST, rows, resolved, (entry) => ({
    key: entry.code ?? 0,
    id: entry.id,
  }));
  const labels = await referenceLabelsOf(page.items);
  return { ...page, items: page.items.map((entry) => toEntry(wallet, entry, labels, locale)) };
}

export async function getStatementEntry(
  reader: StatementReader,
  walletId: string,
  entryId: string,
  locale: string,
): Promise<StatementEntry> {
  const wallet = await readableWallet(reader, walletId);
  const entry = await findWalletEntry(wallet.id, entryId);
  if (!entry) throw new NotFoundError({ messageKey: "wallet.entry_not_found" });
  return toEntry(wallet, entry, await referenceLabelsOf([entry]), locale);
}

export async function getStatementSummary(
  reader: StatementReader,
  walletId: string,
  query: { from?: string | undefined; to?: string | undefined } = {},
): Promise<StatementSummary> {
  const wallet = await readableWallet(reader, walletId);
  const range = rangeOf(query);
  const totals = await summariseWalletEntries(wallet.id, range);
  return {
    walletId: wallet.id,
    currencyCode: wallet.currencyCode,
    from: range.from?.toISOString() ?? null,
    to: range.to?.toISOString() ?? null,
    ...totals,
  };
}
