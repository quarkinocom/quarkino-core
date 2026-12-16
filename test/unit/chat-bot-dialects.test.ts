import { describe, expect, it } from "vitest";
import { redactUrl } from "../../src/config/log-redact.js";
import { encryptSecret } from "../../src/lib/crypto/secret-box.js";
import {
  BALE,
  CHAT_BOT_DIALECTS,
  DECLARED_LIMITS,
  TELEGRAM,
} from "../../src/services/chat-bots/dialects.js";
import { ownContactPhone, readUpdate } from "../../src/services/chat-bots/read-update.js";
import { webhookProofHolds } from "../../src/services/chat-bots/webhook-proof.js";
import { UPDATES, type Dialect } from "../fixtures/chat-bots/recorded.js";

/**
 * The two dialects, held to what each messenger documents (M81 T81.16 AC13).
 * Every place Bale's bot API is not Telegram's is a line of `dialects.ts`, a
 * row of `docs/chat-bots.md` and a test here.
 */
const invoice = {
  chatId: "5001",
  title: "Top-up",
  description: "A top-up of the wallet",
  payload: "cbi_tx1",
  walletToken: "WALLET-TEST-1111111111111111",
  amountMinor: 250_000,
  currencyCode: "IRR",
};

describe("AC13 — every recorded difference between the two dialects", () => {
  it("the API host is the dialect's constant, and two messengers have two", () => {
    expect(TELEGRAM.apiHost).toBe("https://api.telegram.org");
    expect(BALE.apiHost).toBe("https://tapi.bale.ai");
  });

  it("the identity provider is the messenger: a subject of one is nobody at the other", () => {
    expect(CHAT_BOT_DIALECTS.map((dialect) => dialect.identityProvider)).toEqual([
      "telegram",
      "bale",
    ]);
  });

  it("webhook: Telegram is given a secret to return in a header; Bale's setWebhook takes a URL only, so the secret is its last segment", () => {
    const telegram = TELEGRAM.webhookRegistration("https://x.example/webhooks/chat/ch1", "s3cret");
    expect(telegram.params).toEqual({
      url: "https://x.example/webhooks/chat/ch1",
      secret_token: "s3cret",
      allowed_updates: ["message", "edited_message", "callback_query", "pre_checkout_query"],
    });
    expect(TELEGRAM.webhookProof).toBe("header");
    expect(TELEGRAM.webhookHeader).toBe("x-telegram-bot-api-secret-token");

    const bale = BALE.webhookRegistration("https://x.example/webhooks/chat/ch1", "s3cret");
    expect(bale.params).toEqual({ url: "https://x.example/webhooks/chat/ch1/s3cret" });
    expect(BALE.webhookProof).toBe("path");
    expect(BALE.webhookHeader).toBeNull();
  });

  it("text: Telegram is sent MarkdownV2 with a parse_mode and its eighteen characters escaped", () => {
    const rendered = TELEGRAM.renderText(
      "*Paid* 1.5 for _you_ [here](https://x.example/a)",
      "markdown",
    );
    expect(rendered.params).toEqual({ parse_mode: "MarkdownV2" });
    expect(rendered.text).toBe("*Paid* 1\\.5 for _you_ [here](https://x.example/a)");
  });

  it("text: Bale has no parse_mode, reads every text as its own Markdown, and is sent no backslash", () => {
    const rendered = BALE.renderText(
      "*Paid* 1.5 for _you_ [here](https://x.example/a)",
      "markdown",
    );
    expect(rendered.params).toEqual({});
    expect(rendered.text).toBe("*Paid* 1.5 for _you_ [here](https://x.example/a)");
    expect(rendered.text).not.toContain("\\");
  });

  it("text: Bale's markers get the space its page asks for before the first and after the second", () => {
    expect(BALE.renderText("Now*paid*today", "markdown").text).toBe("Now *paid* today");
    expect(BALE.renderText("is_yours_now", "markdown").text).toBe("is _yours_ now");
  });

  it("text: a value's own brackets cannot become a link in either messenger", () => {
    // The engine escaped the value; each dialect keeps it literal its own way.
    const escaped = "From \\[Ali\\]\\(https://evil.example\\)";
    expect(TELEGRAM.renderText(escaped, "markdown").text).toBe(
      "From \\[Ali\\]\\(https://evil\\.example\\)",
    );
    // Bale documents no escape: its page says a link has no space between its
    // two parts, so one is put there.
    expect(BALE.renderText(escaped, "markdown").text).toBe("From [Ali] (https://evil.example)");
    expect(BALE.renderText("[Ali](https://evil.example)", "plain").text).toBe(
      "[Ali] (https://evil.example)",
    );
  });

  it("text: a link whose address holds a parenthesis stays one link in both", () => {
    // In the engine's markup a parenthesis inside an address is escaped.
    const text = "[map](https://x.example/a_\\(b\\))";
    expect(TELEGRAM.renderText(text, "markdown").text).toBe("[map](https://x.example/a_(b\\))");
    expect(BALE.renderText(text, "markdown").text).toBe("[map](https://x.example/a_%28b%29)");
  });

  it("text: a plain text is sent to Telegram with no parse_mode, as it is", () => {
    expect(TELEGRAM.renderText("1.5 * 2 = 3", "plain")).toEqual({
      text: "1.5 * 2 = 3",
      params: {},
    });
  });

  it("caption: Telegram takes 1024 characters, Bale 4096", () => {
    expect(TELEGRAM.captionLimit).toBe(1024);
    expect(BALE.captionLimit).toBe(4096);
  });

  it("invoice: Telegram names a currency; Bale has no such parameter and counts in rials", () => {
    const telegram = TELEGRAM.invoice.params({
      ...invoice,
      currencyCode: "eur",
      amountMinor: 1250,
    });
    expect(telegram).toMatchObject({
      chat_id: "5001",
      payload: "cbi_tx1",
      provider_token: "WALLET-TEST-1111111111111111",
      currency: "EUR",
      prices: [{ label: "Top-up", amount: 1250 }],
    });
    const bale = BALE.invoice.params(invoice);
    expect(bale).not.toHaveProperty("currency");
    expect(bale).toMatchObject({
      provider_token: "WALLET-TEST-1111111111111111",
      prices: [{ label: "Top-up", amount: 250_000 }],
    });
    expect(BALE.invoice.supports("IRR")).toBe(true);
    expect(BALE.invoice.supports("EUR")).toBe(false);
    expect(TELEGRAM.invoice.supports("EUR")).toBe(true);
    expect(BALE.invoice.impliedCurrency).toBe("IRR");
    expect(TELEGRAM.invoice.impliedCurrency).toBeNull();
  });

  it("payment: Bale can be asked what became of a charge (inquireTransaction); Telegram cannot", () => {
    expect(TELEGRAM.invoice.inquiry).toBeNull();
    const inquiry = BALE.invoice.inquiry!;
    expect(inquiry.method).toBe("inquireTransaction");
    expect(inquiry.params("charge-1")).toEqual({ transaction_id: "charge-1" });
    expect(inquiry.read({ id: "t", status: "paid", userID: 1, amount: 250_000 })).toEqual({
      paid: true,
      amountMinor: 250_000,
    });
    for (const status of ["pending", "failed", "rejected"]) {
      expect(inquiry.read({ status, amount: 250_000 }).paid).toBe(false);
    }
    expect(inquiry.read(null)).toEqual({ paid: false, amountMinor: null });
  });

  it("methods: askReview and inquireTransaction are Bale's alone; setMyCommands is Telegram's", () => {
    expect(BALE.methods).toEqual(expect.arrayContaining(["askreview", "inquiretransaction"]));
    expect(TELEGRAM.methods).not.toEqual(expect.arrayContaining(["askreview"]));
    expect(TELEGRAM.methods).not.toEqual(expect.arrayContaining(["inquiretransaction"]));
    expect(TELEGRAM.methods).toContain("setmycommands");
    expect(BALE.methods).not.toContain("setmycommands");
  });

  it("rate: Bale publishes none, so its declared rate is its own and lower, and the provider declares the lower", () => {
    expect(TELEGRAM.limits).toEqual({ maxAttempts: 3, ratePerWindow: 20, windowSeconds: 1 });
    expect(BALE.limits.ratePerWindow).toBeLessThan(TELEGRAM.limits.ratePerWindow);
    expect(DECLARED_LIMITS).toEqual(BALE.limits);
  });

  it.each(CHAT_BOT_DIALECTS)(
    "refusals of $key: 403 is the person, 429 a wait, 5xx the messenger, 401 the token",
    (dialect) => {
      expect(dialect.classify(403)).toBe("blocked");
      expect(dialect.classify(429)).toBe("rate_limited");
      expect(dialect.classify(502)).toBe("unavailable");
      expect(dialect.classify(401)).toBe("unauthorised");
      expect(dialect.classify(404)).toBe("unauthorised");
      expect(dialect.classify(400)).toBe("refused");
    },
  );
});

describe.each(["telegram", "bale"] as const)(
  "AC13 — the same update, read from %s",
  (name: Dialect) => {
    it("a text in a private chat: the sender is the chat", () => {
      expect(readUpdate(UPDATES.text(name, 12, 5001, "hello"))).toEqual({
        updateId: 12n,
        chatId: "5001",
        kind: "message",
        from: {
          subject: "5001",
          displayName: "Sara Ahmadi",
          locale: name === "bale" ? "fa" : "en",
        },
        privateChat: true,
      });
    });

    it("🔴 review A2: a chat is the sender's own only where its id is the sender's, whatever the chat calls itself", () => {
      // Forged, or a messenger's mistake: "private", and somebody else's id.
      const labelled = UPDATES.text(name, 21, 5001, "hi") as {
        message: { chat: { id: number; type: string } };
      };
      labelled.message.chat = { id: 7002, type: "private" };
      expect(readUpdate(labelled)).toMatchObject({
        chatId: "7002",
        from: { subject: "5001" },
        privateChat: false,
      });

      // The other direction: the same update with the sender's id is theirs,
      // with the label and without it.
      const own = UPDATES.text(name, 22, 5001, "hi") as {
        message: { chat: { id: number; type?: string } };
      };
      expect(readUpdate(own)).toMatchObject({ chatId: "5001", privateChat: true });
      own.message.chat = { id: 5001 };
      expect(readUpdate(own)).toMatchObject({ chatId: "5001", privateChat: true });
    });

    it("a shared contact, a pressed button and an edited message are their own kinds", () => {
      expect(readUpdate(UPDATES.contact(name, 13, 5001, "+989120000000"))?.kind).toBe("contact");
      const pressed = readUpdate(UPDATES.button(name, 14, 5001, "menu:1"));
      // The message under a button is the bot's: the sender is who pressed.
      expect(pressed).toMatchObject({ kind: "button", chatId: "5001", from: { subject: "5001" } });
      expect(readUpdate(UPDATES.edited(name, 15, 5001))?.kind).toBe("other");
    });

    it("the question before a payment, and the notice after it", () => {
      const question = readUpdate(UPDATES.preCheckout(name, 16, 5001, "cbi_tx1", 250_000));
      expect(question).toMatchObject({
        kind: "pre_checkout",
        chatId: "5001",
        preCheckout: {
          id: "pcq-16",
          payload: "cbi_tx1",
          totalAmount: 250_000,
          currency: name === "bale" ? "IRR" : "EUR",
        },
      });
      const paid = readUpdate(UPDATES.paid(name, 17, 5001, "cbi_tx1", 250_000));
      expect(paid).toMatchObject({
        kind: "payment",
        paid: {
          payload: "cbi_tx1",
          totalAmount: 250_000,
          chargeId: "charge-17",
          providerChargeId: "track-17",
        },
      });
    });
  },
);

describe.each(["telegram", "bale"] as const)(
  "review A4 — the phone of a shared contact, read from %s",
  (name: Dialect) => {
    /** The update as a handler is given it: what `readUpdate` made of the messenger's object. */
    const given = (raw: unknown) => {
      const read = readUpdate(raw)!;
      return { kind: read.kind as "contact", from: read.from!, raw };
    };
    const PHONE = "+989120000000";

    it("🔴 a contact forwarded from somebody else answers no number: the card is its owner's, not its sender's", () => {
      // 5001 sends the card of 7002.
      const forwarded = given(UPDATES.contact(name, 31, 5001, PHONE, 7002));
      expect(forwarded.kind).toBe("contact");
      expect(ownContactPhone(forwarded)).toBeNull();
    });

    it("the sender's own contact answers its number: the same update, with the sender's id on the card", () => {
      expect(ownContactPhone(given(UPDATES.contact(name, 32, 5001, PHONE)))).toBe(PHONE);
      // An id that arrives as text is the same id.
      const asText = UPDATES.contact(name, 33, 5001, PHONE) as unknown as {
        message: { contact: { user_id: unknown } };
      };
      asText.message.contact.user_id = "5001";
      expect(ownContactPhone(given(asText))).toBe(PHONE);
    });

    it("a card with no user id, a null one, or no number answers null", () => {
      const bare = UPDATES.contact(name, 34, 5001, PHONE) as unknown as {
        message: { contact: Record<string, unknown> };
      };
      delete bare.message.contact.user_id;
      expect(ownContactPhone(given(bare))).toBeNull();
      bare.message.contact.user_id = null;
      expect(ownContactPhone(given(bare))).toBeNull();

      const numberless = UPDATES.contact(name, 35, 5001, PHONE) as unknown as {
        message: { contact: Record<string, unknown> };
      };
      delete numberless.message.contact.phone_number;
      expect(ownContactPhone(given(numberless))).toBeNull();
    });

    it("an update that is not a contact, or whose sender is not the one it was read for, answers null", () => {
      const text = readUpdate(UPDATES.text(name, 36, 5001, PHONE))!;
      expect(
        ownContactPhone({ kind: text.kind as "message", from: text.from!, raw: {} }),
      ).toBeNull();

      // Assembled by hand: 7002's own card, presented as an update of 5001.
      const theirs = UPDATES.contact(name, 37, 7002, PHONE);
      const mine = readUpdate(UPDATES.contact(name, 38, 5001, PHONE))!;
      expect(ownContactPhone({ kind: "contact", from: mine.from!, raw: theirs })).toBeNull();
      for (const raw of [null, "x", [], {}, { message: null }, { message: { contact: "card" } }]) {
        expect(ownContactPhone({ kind: "contact", from: mine.from!, raw })).toBeNull();
      }
    });
  },
);

describe("review A4 — where the reader is", () => {
  it("is exported by the module's public entry, which is where another module imports from", async () => {
    const entry = await import("../../src/modules/chat_bots/public/index.js");
    expect(entry.ownContactPhone).toBe(ownContactPhone);
  });
});

describe("an update is untrusted input", () => {
  it.each([null, "x", [], {}, { update_id: "7" }, { update_id: -1 }, { update_id: 1.5 }])(
    "%j is not an update",
    (raw) => expect(readUpdate(raw)).toBeNull(),
  );

  it("a message in a group is not the sender's own chat", () => {
    const update = UPDATES.text("telegram", 20, 5001, "hi") as {
      message: { chat: { id: number; type: string } };
    };
    update.message.chat = { id: -100200, type: "group" };
    expect(readUpdate(update)).toMatchObject({ chatId: "-100200", privateChat: false });
  });

  it("an update naming nobody and no chat cannot be kept in order and is not one", () => {
    expect(readUpdate({ update_id: 3, message: { text: "x" } })).toBeNull();
  });
});

describe("AC5 — the webhook's proof (unit)", () => {
  const stored = (dialect: string, secret: string | null) => ({
    dialect,
    token: encryptSecret("1000000001:FIXTURE"),
    ...(secret ? { webhookSecret: encryptSecret(secret) } : {}),
  });
  const presented = (header: string | undefined, segment: string | undefined) => ({
    header: (name: string) => (name === "x-telegram-bot-api-secret-token" ? header : undefined),
    segment,
  });

  it("a header dialect is proved by its header, on the route that has no segment", () => {
    expect(webhookProofHolds(stored("telegram", "right"), presented("right", undefined))).toBe(
      true,
    );
    expect(webhookProofHolds(stored("telegram", "right"), presented("wrong", undefined))).toBe(
      false,
    );
    expect(webhookProofHolds(stored("telegram", "right"), presented(undefined, undefined))).toBe(
      false,
    );
  });

  it("a header dialect is not served through the path's door, with the right secret in either place", () => {
    expect(webhookProofHolds(stored("telegram", "right"), presented(undefined, "right"))).toBe(
      false,
    );
    expect(webhookProofHolds(stored("telegram", "right"), presented("right", "right"))).toBe(false);
  });

  it("a path dialect is proved by the segment, and a header proves nothing for it", () => {
    expect(webhookProofHolds(stored("bale", "right"), presented(undefined, "right"))).toBe(true);
    expect(webhookProofHolds(stored("bale", "right"), presented(undefined, "wrong"))).toBe(false);
    expect(webhookProofHolds(stored("bale", "right"), presented("right", undefined))).toBe(false);
  });

  it("no webhook set, no channel, or a dialect nobody speaks: nothing proves itself, not even the empty secret", () => {
    expect(webhookProofHolds(stored("bale", null), presented(undefined, ""))).toBe(false);
    expect(webhookProofHolds(stored("bale", null), presented(undefined, "anything"))).toBe(false);
    expect(webhookProofHolds(null, presented("x", undefined))).toBe(false);
    expect(webhookProofHolds(stored("signal", "right"), presented("right", "right"))).toBe(false);
  });
});

describe("the request log never holds a path secret", () => {
  it("censors the segment after the channel, and leaves the header route as it was", () => {
    expect(redactUrl("/webhooks/chat/ch_1/s3cretSegment")).toBe("/webhooks/chat/ch_1/[redacted]");
    expect(redactUrl("/webhooks/chat/ch_1/s3cretSegment?x=1")).toBe(
      "/webhooks/chat/ch_1/[redacted]?x=1",
    );
    expect(redactUrl("/webhooks/chat/ch_1")).toBe("/webhooks/chat/ch_1");
    expect(redactUrl("/webhooks/payment/stripe")).toBe("/webhooks/payment/stripe");
  });
});
