import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";
import {
  ENTRY_REASON_MESSAGE_KEYS,
  WALLET_ENTRY_REASON,
  tellEntryReason,
} from "../../src/modules/wallet/public/entry-reasons.js";
import { enWallet } from "../../src/modules/wallet/messages/en/wallet.js";
import { faWallet } from "../../src/modules/wallet/messages/fa/wallet.js";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * The system's own words on a wallet's entry: one closed list, which every
 * writer takes its words from and every reader is told in their language.
 */

const SRC = join(process.cwd(), "src");
/** A file that can write an entry: the wallet's own, or one that moves money through its contract. */
const WALLET_FILE = /^(services|repositories|modules|controllers)\/wallet\//;
const USES_WALLET = /\bwalletApi\b/;

/** Every string written as a `reason` in `source`, but for a refusal's (`credited: false`). */
function writtenReasons(file: string, source: string): string[] {
  const found: string[] = [];
  const literalsIn = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) && node.text === "") return; // no words
    if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) {
      const tree = node.getSourceFile();
      const { line } = tree.getLineAndCharacterOfPosition(node.getStart());
      found.push(`${file}:${line + 1} ${node.getText()}`);
      return;
    }
    ts.forEachChild(node, literalsIn);
  };
  const visit = (node: ts.Node): void => {
    if (
      ts.isPropertyAssignment(node) &&
      node.name.getText() === "reason" &&
      !node.parent.properties.some((sibling) => sibling.name?.getText() === "credited")
    ) {
      literalsIn(node.initializer);
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true));
  return found;
}

describe("the system's words on a wallet entry", () => {
  beforeAll(() => composeFirstParty());

  it("🔴 are written from the list, never as a literal beside the movement", () => {
    const files = readdirSync(SRC, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
      // Why each table is classed as it is: a declaration, not an entry.
      .filter((file) => file !== "modules/wallet/models.ts")
      .map((file) => ({ file, source: readFileSync(join(SRC, file), "utf8") }))
      .filter(({ file, source }) => WALLET_FILE.test(file) || USES_WALLET.test(source));
    const names = files.map(({ file }) => file);
    expect(names).toContain("repositories/wallet/wallet.repository.ts");
    expect(names).toContain("services/checkout/checkout.service.ts");

    expect(
      files.flatMap(({ file, source }) => writtenReasons(file, source)),
      "A reason written here reaches a customer's statement: add it to WALLET_ENTRY_REASON with its message, and write it from there.",
    ).toEqual([]);
  });

  it("sees a literal, one behind a fallback or in a template, and not a refusal's", () => {
    const source = [
      'append({ reason: "a new sentence" });',
      'append({ reason: detail.reason ?? "a fallback" });',
      "append({ reason: `for ${id}` });",
      'const refusal = { credited: false, reason: "for an operator" };',
      "append({ reason: WALLET_ENTRY_REASON.topUp });",
    ].join("\n");
    expect(writtenReasons("x.ts", source)).toEqual([
      'x.ts:1 "a new sentence"',
      'x.ts:2 "a fallback"',
      "x.ts:3 `for ${id}`",
    ]);
  });

  // Read from the catalogues themselves: `resolveMessage` answers a missing
  // Persian message in English, and would hide it.
  it.each(Object.values(WALLET_ENTRY_REASON))(
    "🔴 “%s” has its message in each language",
    (words) => {
      const key = ENTRY_REASON_MESSAGE_KEYS[words];
      expect(enWallet[key], `${key} in English`).toMatch(/\S/);
      expect(faWallet[key], `${key} in Persian`).toMatch(/[\u0600-\u06ff]/);
      expect(tellEntryReason({ kind: "TRANSFER", reason: words }, "fa")).toBe(faWallet[key]);
      expect(tellEntryReason({ kind: "TRANSFER", reason: words }, "en")).toBe(enWallet[key]);
    },
  );

  it("🔴 the stored words are the ledger's, and stay as rows hold them", () => {
    expect(Object.values(WALLET_ENTRY_REASON)).toEqual([
      "wallet top-up",
      "top-up refunded",
      "wallet transfer",
      "wallet conversion",
      "account merge",
      "checkout",
    ]);
  });

  it("a person's words are theirs: an adjustment's always, and any the list does not have", () => {
    expect(tellEntryReason({ kind: "ADMIN_ADJUST", reason: "checkout" }, "fa")).toBe("checkout");
    expect(tellEntryReason({ kind: "TRANSFER", reason: "Wallet top-up!" }, "fa")).toBe(
      "Wallet top-up!",
    );
    expect(tellEntryReason({ kind: "TRANSFER", reason: "constructor" }, "fa")).toBe("constructor");
    expect(tellEntryReason({ kind: "ORDER_REFUND", reason: null }, "fa")).toBeNull();
  });
});
