import { describe, expect, it } from "vitest";
import type { ModuleDefinition } from "../../src/modules/types.js";
import { composeUnits } from "../../src/modules/composition.js";
import { runInComposition } from "../../src/modules/composed.js";
import { defineModule } from "../../src/modules/define.js";
import { selectModules } from "../../src/modules/selection.js";
import {
  WALLET_ENTRY_KINDS,
  WALLET_ENTRY_KIND_MAX_LENGTH,
  defineWalletEntryKind,
  storedKind,
  walletEntryKind,
  type WalletEntryKind,
} from "../../src/modules/wallet/public/entry-kinds.js";
import { WalletEntryKind as ReleasedKind } from "../../src/generated/prisma/client.js";
import { strategiesOf } from "../../src/services/strategies/registry.js";

/**
 * `wallet.ledger.entryKind` (M80 T80.3, D80.3): what a ledger entry can be is
 * what the composed modules declare, and nothing else.
 *
 * The six kinds 1.0 kept in a database enum are declared here by the two
 * modules that write them, so a statement of a released instance reads as it
 * did; a module of a project adds its own beside them; and two modules cannot
 * mean different things by one key.
 */

const compose = (...modules: (string | ModuleDefinition)[]) =>
  composeUnits(selectModules(modules).units);

const kind = (key: string, over: Partial<WalletEntryKind> = {}) =>
  defineWalletEntryKind({
    key,
    label: key,
    direction: "debit",
    labelKey: `probe.kind.${key}`,
    ...over,
  });

const unit = (id: string, ...kinds: ReturnType<typeof kind>[]) =>
  defineModule({
    id,
    label: id,
    description: `The ${id} probe.`,
    dependsOn: ["wallet"],
    contributes: { strategies: kinds },
  });

const declared = (composition: ReturnType<typeof compose>) =>
  runInComposition(composition, () =>
    strategiesOf(WALLET_ENTRY_KINDS)
      .map((entry) => entry.key)
      .sort(),
  );

describe("wallet.ledger.entryKind", () => {
  it("has the wallet declare the kinds it writes with no other module's help", () => {
    expect(declared(compose("wallet"))).toEqual([
      // M81 T81.12: a balance leaving an absorbed account, and arriving on its survivor.
      "account_merge_in",
      "account_merge_out",
      "admin_adjust",
      "deposit",
      "deposit_reversal",
      "transfer",
    ]);
  });

  it("has every kind 1.0 stored declared once the shop is composed, and one more since", () => {
    const kinds = declared(compose("content", "wallet", "commerce"));
    // 1.1 added a kind the released enum does not have (M80 T80.5): a kind is
    // a declaration now, and the enum is only what 1.0 could store.
    // 2.0 adds the two halves of a merged account's balance (M81 T81.12).
    const SINCE = ["DEPOSIT_REVERSAL", "ACCOUNT_MERGE_OUT", "ACCOUNT_MERGE_IN"];
    expect(kinds.map(storedKind).sort()).toEqual([...Object.values(ReleasedKind), ...SINCE].sort());
  });

  it("answers a kind by the name the ledger stores it under", () => {
    runInComposition(compose("content", "wallet", "commerce"), () => {
      expect(walletEntryKind("ORDER_PAYMENT")).toMatchObject({ direction: "debit" });
      expect(walletEntryKind("ORDER_REFUND")).toMatchObject({ direction: "credit" });
      expect(walletEntryKind("CASHBACK")).toMatchObject({ direction: "credit" });
      expect(walletEntryKind("ADMIN_ADJUST")).toMatchObject({ direction: "both" });
      expect(walletEntryKind("PROBE_LOOKUP")).toBeUndefined();
    });
    // Without the shop its kinds are not kinds: nothing there writes them.
    runInComposition(compose("wallet"), () => {
      expect(walletEntryKind("ORDER_PAYMENT")).toBeUndefined();
    });
  });

  it("takes a kind from a module that is not first-party", () => {
    const composition = compose("wallet", unit("probe_service", kind("probe_lookup")));
    expect(declared(composition)).toContain("probe_lookup");
    runInComposition(composition, () => {
      expect(walletEntryKind(storedKind("probe_lookup"))).toEqual({
        direction: "debit",
        labelKey: "probe.kind.probe_lookup",
      });
    });
  });

  it("does not compose two units that declare one key, and names both (AC8)", () => {
    expect(() =>
      compose(
        "wallet",
        unit("probe_one", kind("probe_shared")),
        unit("probe_two", kind("probe_shared")),
      ),
    ).toThrow(/probe_one[\s\S]*probe_two|probe_two[\s\S]*probe_one/);
    // A released kind is a key as well: a module cannot redefine an adjustment.
    expect(() => compose("wallet", unit("probe_three", kind("admin_adjust")))).toThrow(
      /admin_adjust/,
    );
  });

  it("refuses a kind with no direction it could be written in, no name, or a key the column cannot hold", () => {
    expect(() => kind("probe_sideways", { direction: "sideways" as never })).toThrow(
      /does not implement wallet\.ledger\.entryKind/,
    );
    expect(() => kind("probe_nameless", { labelKey: " " })).toThrow(
      /does not implement wallet\.ledger\.entryKind/,
    );
    expect(() => kind("p".repeat(WALLET_ENTRY_KIND_MAX_LENGTH + 1))).toThrow(/longer than/);
  });
});
