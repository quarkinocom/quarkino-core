import { afterAll, beforeEach, describe, expect, it } from "vitest";

/**
 * How an override reaches every process (#20 D14, ADR D-012 E), against a real
 * database and Redis.
 *
 * "Another process" is played by writing the rows directly, as a second API
 * or a worker would have: this process's snapshot does not know, until one of
 * its two checks notices.
 */

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const runtime = await import("../../src/services/i18n/message-override-runtime.js");
const { bumpMessageOverrideStamp } = await import("../../src/lib/cache/message-override-stamp.js");
const { baseMessage, resolveMessage } = await import("../../src/i18n/message-catalog.js");
const { digestOf } = await import("../../src/services/i18n/message-override-rules.js");

const BLANK = "message_override.blank";
const sound = (message: string) => ({
  locale: "fa",
  key: BLANK,
  message,
  baseDigest: digestOf(baseMessage("fa", BLANK) ?? ""),
});

// The catalogues are composed by an app; one is built for the whole file.
const app = await buildApp();
await app.ready();
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await runtime.loadMessageOverrides();
});

describe("the snapshot of the message overrides (D-012 E)", () => {
  it("the boot loads the overrides before the app answers", async () => {
    await prisma.messageOverride.create({ data: sound("از آغاز.") });
    const booted = await buildApp();
    try {
      await booted.ready();
      expect(resolveMessage(BLANK, "fa")).toBe("از آغاز.");
      expect(runtime.loadedMessageOverrides()).toMatchObject({ rows: 1, applied: 1 });
    } finally {
      await booted.close();
    }
  });

  it("another process's write is seen on the next stamp read, and not before", async () => {
    await prisma.messageOverride.create({ data: sound("از جای دیگر.") });
    expect(resolveMessage(BLANK, "fa")).toBe(baseMessage("fa", BLANK));
    // Nothing moved the stamp yet: a stamp tick does not reload.
    expect(await runtime.checkMessageOverrides(false)).toBe(false);
    await bumpMessageOverrideStamp();
    expect(await runtime.checkMessageOverrides(false)).toBe(true);
    expect(resolveMessage(BLANK, "fa")).toBe("از جای دیگر.");
    // And once current, a tick is quiet.
    expect(await runtime.checkMessageOverrides(true)).toBe(false);
  });

  it("🔴 a write whose increment was lost, with Redis up, is healed by the row comparison", async () => {
    await prisma.messageOverride.create({ data: sound("بی‌مهر.") });
    expect(await runtime.checkMessageOverrides(false)).toBe(false);
    expect(await runtime.checkMessageOverrides(true)).toBe(true);
    expect(resolveMessage(BLANK, "fa")).toBe("بی‌مهر.");
  });

  it("a removal elsewhere is seen by the count, and an edit by the latest change", async () => {
    const row = await prisma.messageOverride.create({ data: sound("نخست.") });
    await runtime.loadMessageOverrides();
    await prisma.messageOverride.update({
      where: { id: row.id },
      data: { message: "دوم.", updatedAt: new Date(Date.now() + 1000) },
    });
    expect(await runtime.checkMessageOverrides(true)).toBe(true);
    expect(resolveMessage(BLANK, "fa")).toBe("دوم.");
    await prisma.messageOverride.delete({ where: { id: row.id } });
    expect(await runtime.checkMessageOverrides(true)).toBe(true);
    expect(resolveMessage(BLANK, "fa")).toBe(baseMessage("fa", BLANK));
  });

  it("an orphaned or invalid row is loaded and left out of the snapshot", async () => {
    await prisma.messageOverride.createMany({
      data: [
        { locale: "fa", key: "retired.key", message: "x", baseDigest: "-" },
        { locale: "fa", key: "message_override.too_long", message: "{limit}", baseDigest: "-" },
      ],
    });
    const loaded = await runtime.loadMessageOverrides();
    expect(loaded).toMatchObject({ rows: 2, applied: 0 });
    expect(resolveMessage("message_override.too_long", "fa")).toBe(
      baseMessage("fa", "message_override.too_long"),
    );
  });
});
