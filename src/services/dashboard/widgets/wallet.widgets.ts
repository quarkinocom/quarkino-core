import { prisma } from "../../../database/prisma.js";
import { defineDashboardWidget } from "./define.js";
import type { DashboardWidgetDefinition } from "./types.js";

/**
 * The wallet module's dashboard widget (M36; the wallet's own since M80 T80.2).
 *
 *   - `commerce.wallet` — the outstanding balance owed to customers, per
 *     currency (the sum of materialised wallet balances), so finance can see
 *     what the instance owes at a glance.
 *
 * 🔴 The key keeps its `commerce.` prefix on purpose. A dashboard stores the
 * keys of the widgets an operator placed on it, so renaming this one would
 * take it off every dashboard that has it. Whose widget it is, is said by the
 * manifest that contributes it, not by its key.
 */
export const walletWidgets: DashboardWidgetDefinition[] = [
  defineDashboardWidget({
    key: "commerce.wallet",
    title: "Wallet liability",
    titleKey: "wallet_widget.commerce_wallet.title",
    description: "Outstanding store-credit balance owed to customers, per currency.",
    descriptionKey: "wallet_widget.commerce_wallet.description",
    icon: "wallet",
    category: "sales",
    capability: "users:manage",
    answersFor: {
      kind: "shared",
      because: "a wallet is an account's, and the wallet pages open any account's",
    },
    feature: "wallet",
    kind: "list",
    sizes: ["S", "M"],
    configurable: false,
    cacheTtlSeconds: 300,
    resolve: async () => {
      const rows = await prisma.wallet.groupBy({
        by: ["currencyCode"],
        _sum: { balanceMinor: true },
        _count: true,
      });
      const items = rows.map((r) => ({
        currency: r.currencyCode,
        outstandingMinor: r._sum.balanceMinor ?? 0,
        wallets: r._count,
      }));
      return { kind: "list", items };
    },
  }),
];
