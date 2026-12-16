import { describe, expect, it } from "vitest";
import { NOTIFICATION_GROUPS, MANDATORY_GROUPS } from "../events/groups.js";
import { broadcastEvents } from "../events/broadcast.events.js";
import { UNSUBSCRIBE_VARIABLE } from "../events/define.js";
import { CHANNEL_KINDS } from "../channels/kinds.js";
import { collectPlaceholders } from "../render/interpolate.js";
import { statedUnitPrice } from "../providers/types.js";
import {
  BROADCAST_CLASSES,
  BROADCAST_EVENT,
  BROADCAST_TEXT_VARIABLE,
  COPY_WITHOUT_TEXT,
  COPY_WITHOUT_UNSUBSCRIBE,
  contentForLocale,
  copyRefusal,
  renderBroadcastMessage,
} from "./message.js";

const eventOf = (key: string) => broadcastEvents.find((event) => event.key === key)!;
const copyOf = (key: string, kind: (typeof CHANNEL_KINDS)[number]) => {
  const event = eventOf(key);
  return { ...(event.defaultsByKind?.[kind] ?? event.defaults), locale: "en" };
};

describe("what a broadcast is sent as (M81 T81.17)", () => {
  it("🔒 neither class can be mandatory: each is an event of a group a person may switch off", () => {
    for (const messageClass of BROADCAST_CLASSES) {
      const event = eventOf(BROADCAST_EVENT[messageClass]);
      expect(event, messageClass).toBeDefined();
      expect(MANDATORY_GROUPS, messageClass).not.toContain(event.group);
      expect(NOTIFICATION_GROUPS[event.group].mandatory, messageClass).toBe(false);
    }
  });

  it("🔒 `marketing` is consent-gated and of a marketing group; `service` is neither", () => {
    const marketing = eventOf(BROADCAST_EVENT.marketing);
    expect(marketing.transactional).toBe(false);
    expect(NOTIFICATION_GROUPS[marketing.group].marketing).toBe(true);
    const service = eventOf(BROADCAST_EVENT.service);
    expect(service.transactional).toBe(true);
    expect(NOTIFICATION_GROUPS[service.group].marketing).toBe(false);
  });

  it("each class reaches every kind, and its copy for every kind renders the operator's text", () => {
    for (const messageClass of BROADCAST_CLASSES) {
      const event = eventOf(BROADCAST_EVENT[messageClass]);
      expect([...event.channels].sort(), messageClass).toEqual([...CHANNEL_KINDS].sort());
      for (const kind of CHANNEL_KINDS) {
        const copy = copyOf(event.key, kind);
        expect(copyRefusal(copy, messageClass), `${messageClass} ${kind}`).toBeNull();
        expect(collectPlaceholders(copy.body)).toContain(BROADCAST_TEXT_VARIABLE);
        if (messageClass === "marketing") {
          expect(collectPlaceholders(copy.body), kind).toContain(UNSUBSCRIBE_VARIABLE);
        }
      }
    }
  });

  it("refuses a copy that leaves the text out, and a marketing copy with no way out", () => {
    expect(copyRefusal({ subject: "s", body: "<p>Hello</p>" }, "service")).toBe(COPY_WITHOUT_TEXT);
    expect(copyRefusal({ subject: "s", body: "<p>{{text}}</p>" }, "service")).toBeNull();
    expect(copyRefusal({ subject: "s", body: "<p>{{text}}</p>" }, "marketing")).toBe(
      COPY_WITHOUT_UNSUBSCRIBE,
    );
  });
});

describe("one recipient's message", () => {
  const content = { subject: "Closed on Friday", text: "We are closed.\nBack <b>Monday</b> & on." };
  const target = { to: "a@example.test", siteName: "Shop" };

  it("an email keeps the line breaks, and what the operator typed is text, never markup", () => {
    const message = renderBroadcastMessage(copyOf("broadcasts.service", "email"), content, {
      ...target,
      contract: "email",
    });
    expect(message).toMatchObject({
      shape: "email",
      to: "a@example.test",
      subject: content.subject,
    });
    if (message.shape !== "email") throw new Error("not an email");
    expect(message.html).toContain("We are closed.<br>Back &lt;b&gt;Monday&lt;/b&gt; &amp; on.");
    expect(message.html).not.toContain("<b>Monday</b>");
    expect(message.text).toContain("We are closed.\nBack <b>Monday</b> & on.");
    // The token the text travelled as is in none of the three parts.
    expect(message.subject + message.html + message.text).not.toMatch(/broadcasttext[0-9a-f]{32}/);
  });

  it("a marketing email carries the recipient's own way out, as a link", () => {
    const message = renderBroadcastMessage(copyOf("broadcasts.marketing", "email"), content, {
      ...target,
      contract: "email",
      unsubscribeUrl: "https://api.example.test/u/abc",
    });
    expect(message.shape === "email" && message.html).toContain(
      'href="https://api.example.test/u/abc"',
    );
  });

  it("a text message is the text on one line, and a chat keeps its lines and escapes the markup's own characters", () => {
    const sms = renderBroadcastMessage(
      copyOf("broadcasts.service", "sms"),
      { text: "Closed.\nBack Monday." },
      { ...target, contract: "text" },
    );
    expect(sms).toMatchObject({ shape: "text", text: "Closed. Back Monday." });

    const chat = renderBroadcastMessage(
      copyOf("broadcasts.service", "chat"),
      {
        text: "Closed *today*.\nBack Monday.",
        assetId: "asset-1",
        buttons: [{ text: "Hours", url: "https://example.test/hours" }],
      },
      { ...target, to: "account-1", contract: "chat" },
    );
    expect(chat).toEqual({
      shape: "chat",
      to: "account-1",
      format: "markdown",
      text: "Closed \\*today\\*.\nBack Monday.",
      buttons: [{ text: "Hours", url: "https://example.test/hours" }],
      media: { assetId: "asset-1" },
    });
  });

  it("an inbox row has the subject as its title and carries only the ids it was given", () => {
    const row = renderBroadcastMessage(copyOf("broadcasts.service", "inbox"), content, {
      ...target,
      to: "account-1",
      contract: "inbox",
      data: { broadcastId: "b-1" },
    });
    expect(row).toMatchObject({
      shape: "inbox",
      title: "Closed on Friday",
      data: { broadcastId: "b-1" },
    });
  });

  it("a person is sent their own locale's content, or the default locale's, or nothing", () => {
    const written = { en: { text: "Hello" }, fa: { text: "سلام" } };
    expect(contentForLocale(written, "fa", "en")).toEqual({ locale: "fa", content: written.fa });
    expect(contentForLocale(written, "de", "en")).toEqual({ locale: "en", content: written.en });
    expect(contentForLocale({ fa: written.fa }, "de", "en")).toBeNull();
  });
});

describe("what a channel says one unit costs", () => {
  it("reads the two fields the gateways share, and answers none where no price is stated", () => {
    expect(
      statedUnitPrice({ pricePerMessageMinor: 7, currencyCode: "usd" }, "segments", "EUR"),
    ).toEqual({ unitKind: "segments", costMinor: 7, currencyCode: "USD" });
    expect(statedUnitPrice({ pricePerMessageMinor: "12.9" }, "segments", "IRR")).toEqual({
      unitKind: "segments",
      costMinor: 12,
      currencyCode: "IRR",
    });
    for (const config of [{}, null, { pricePerMessageMinor: 0 }, { pricePerMessageMinor: "x" }]) {
      expect(statedUnitPrice(config, "segments", "EUR")).toBeNull();
    }
  });
});
