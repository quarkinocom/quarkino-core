import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  addressesUser,
  CHANNEL_ADDRESSING,
  CHANNEL_KINDS,
  KIND_FOR_TYPE,
} from "../../src/services/notifications/channels/kinds.js";

/**
 * Every channel kind says what it addresses (M68 T68.4, #681 AC 4).
 *
 * The bug this replaces existed because the answer was IMPLIED by a ternary —
 * `group.kind === "inbox" ? profile.id : address` — which was right while
 * `inbox` was the only kind addressing a person, and became wrong the moment
 * `push` was added beside it. Nothing failed, because nothing asked: a rule
 * spread across two conditionals has no place to be incomplete.
 *
 * 🔒 THE CORPUS IS DERIVED FROM `CHANNEL_KINDS`, NOT LISTED HERE. A test that
 * checks the four kinds it happens to name reports nothing about the fifth, and
 * the fifth is the entire failure mode — the first milestone to add a kind is
 * the one that would inherit the silence.
 *
 * The type is the first guard: `Record<ChannelKind, …>` makes an omission a
 * compile error. This is the second, for the case where somebody widens the
 * type by hand rather than answering the question.
 */

const KINDS_FILE = join(import.meta.dirname, "../../src/services/notifications/channels/kinds.ts");

describe("every channel kind declares what it addresses (#681 AC 4)", () => {
  it("reads a real corpus, so the rules below are not vacuous", () => {
    // Without this, an empty `CHANNEL_KINDS` satisfies every assertion after it.
    expect(CHANNEL_KINDS.length).toBeGreaterThanOrEqual(4);
    expect([...CHANNEL_KINDS]).toContain("push");
  });

  it("🔒 has an entry for EVERY kind, named — a missing one fails here by name", () => {
    const missing = CHANNEL_KINDS.filter((kind) => CHANNEL_ADDRESSING[kind] === undefined);
    expect(missing, "these kinds do not say what they address").toEqual([]);
    // Both directions: an entry for a kind that no longer exists is a rule
    // about nothing, and it is how a stale answer outlives its question.
    expect(Object.keys(CHANNEL_ADDRESSING).sort()).toEqual([...CHANNEL_KINDS].sort());
  });

  it("🔒 answers only 'user' or 'address' — never a third thing the send path cannot use", () => {
    for (const kind of CHANNEL_KINDS) {
      expect(["user", "address"], `${kind} declares an unusable addressing`).toContain(
        CHANNEL_ADDRESSING[kind],
      );
    }
  });

  it("🔴 the kinds that address a person are chat, inbox and push, by name", () => {
    // Named rather than counted. "Two kinds address a user" is satisfied by the
    // wrong two — which is exactly the state #681 describes, where `push` was
    // treated as addressing a destination and delivered to nobody.
    // `chat` joined them at M81 T81.15: a delivery of it holds the account,
    // and the worker finds the person's subject at the identity provider each
    // channel names. Handed an address, it would look an identity up by one.
    const users = CHANNEL_KINDS.filter((kind) => addressesUser(kind)).sort();
    expect(users).toEqual(["chat", "inbox", "push"]);

    const addresses = CHANNEL_KINDS.filter((kind) => !addressesUser(kind)).sort();
    expect(addresses).toEqual(["email", "sms"]);
  });

  it("🔒 and every shipped provider type resolves to a kind that has an answer", () => {
    // The send path arrives by TYPE (`WEB_PUSH`), not by kind. A type mapped to
    // a kind with no addressing rule would reach the ternary this replaces.
    const types = Object.keys(KIND_FOR_TYPE);
    expect(types.length).toBeGreaterThanOrEqual(4);
    for (const type of types) {
      const kind = KIND_FOR_TYPE[type]!;
      expect(
        CHANNEL_ADDRESSING[kind],
        `${type} maps to ${kind}, which declares nothing`,
      ).toBeDefined();
    }
  });

  it("🔒 the declaration lives beside the kind definition, not in the send path", () => {
    // #681's DoD asks for this specifically, and it is not decoration: the
    // reason the old rule drifted is that it lived where it was USED. A file
    // assertion is the only way to state "and it stays here".
    expect(readFileSync(KINDS_FILE, "utf8")).toContain("CHANNEL_ADDRESSING");
    const notify = readFileSync(
      join(import.meta.dirname, "../../src/services/notifications/notify.ts"),
      "utf8",
    );
    // The send path may ASK the question; it may not answer it.
    expect(notify).not.toMatch(/CHANNEL_ADDRESSING\s*[:=]/);
    expect(notify).toContain("addressesUser(group.kind)");
  });
});
