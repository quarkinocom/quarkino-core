import { Readable } from "node:stream";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/** What storage was asked for, and by which target. No bucket is reached. */
const storage = vi.hoisted(() => ({
  reads: [] as { target: string | null; key: string }[],
  objects: new Map<string, Buffer>(),
}));
vi.mock("../../src/lib/storage/s3-storage.js", async (original) => ({
  ...(await original<typeof import("../../src/lib/storage/s3-storage.js")>()),
  storageForTarget: (target: string | null | undefined) => ({
    getObject: (key: string) => {
      storage.reads.push({ target: target ?? null, key });
      const bytes = storage.objects.get(key);
      if (!bytes) return Promise.reject(new Error("no such object"));
      return Promise.resolve({ body: Readable.from([bytes]) });
    },
  }),
}));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");
const { ChannelSendError } =
  await import("../../src/modules/kernel/public/notification-channels.js");
const { chatBotApiProvider } = await import("../../src/services/chat-bots/provider.js");
const { setChatBotTransportForTests } = await import("../../src/services/chat-bots/transport.js");
const { FIXTURE_TOKEN, recordedApi } = await import("../fixtures/chat-bots/recorded.js");

/**
 * A chat message that carries an asset (M81 T81.16 AC2), for each dialect.
 * No template sets `media`: it is there for a sender that composes a message
 * itself, so the provider is handed one directly, as the worker hands it.
 */
const api = recordedApi();
const PNG = Buffer.from("89504e470d0a1a0a-fixture-image-bytes", "utf8");
const PDF = Buffer.from("%PDF-1.7 fixture document bytes", "utf8");

afterAll(() => setChatBotTransportForTests(null));

beforeEach(async () => {
  await resetDatabase();
  api.reset();
  storage.reads.length = 0;
  storage.objects.clear();
  setChatBotTransportForTests(api.transport);
});

let n = 0;
async function asset(data: {
  mimeType: string;
  bytes: Buffer;
  isPrivate?: boolean;
  storageTarget?: string | null;
  scanStatus?: "CLEAN" | "INFECTED" | "PENDING" | "SKIPPED";
  sizeBytes?: number;
}) {
  const tag = `chat-media-${process.pid}-${++n}`;
  const row = await prisma.asset.create({
    data: {
      kind: data.mimeType.startsWith("image/") ? "IMAGE" : "RAW",
      storageKey: `media/${tag}`,
      mimeType: data.mimeType,
      sizeBytes: data.sizeBytes ?? data.bytes.length,
      originalName: `${tag}.${data.mimeType === "image/png" ? "png" : "pdf"}`,
      checksum: tag.padEnd(64, "0").slice(0, 64),
      isPrivate: data.isPrivate ?? false,
      storageTarget: data.storageTarget ?? null,
      scanStatus: data.scanStatus ?? "CLEAN",
    },
  });
  storage.objects.set(row.storageKey, data.bytes);
  return row;
}

const config = (dialect: string) => ({ dialect, token: encryptSecret(FIXTURE_TOKEN) });
const send = (dialect: string, assetId: string, extra: object = {}) =>
  chatBotApiProvider.send(config(dialect), {
    shape: "chat",
    to: "5001",
    text: "Your *receipt*.",
    format: "markdown",
    media: { assetId },
    ...extra,
  });

describe.each(["telegram", "bale"] as const)(
  "a message with an asset, through a %s bot",
  (dialect) => {
    it("AC2: an image's bytes are sent as a photo, uploaded, with the text as its caption", async () => {
      const image = await asset({ mimeType: "image/png", bytes: PNG });

      await send(dialect, image.id);

      expect(api.requests).toHaveLength(1);
      const [request] = api.requests;
      expect(request!.method).toBe("sendPhoto");
      expect(request!.file).toMatchObject({
        field: "photo",
        mimeType: "image/png",
        filename: image.originalName,
      });
      expect(request!.file!.bytes.equals(PNG)).toBe(true);
      expect(request!.params).toEqual(
        dialect === "telegram"
          ? { chat_id: "5001", caption: "Your *receipt*\\.", parse_mode: "MarkdownV2" }
          : { chat_id: "5001", caption: "Your *receipt* ." },
      );
    });

    it("AC2: a private asset is read through the kernel's own reader, from its own storage target, and the messenger is handed no URL", async () => {
      const image = await asset({
        mimeType: "image/png",
        bytes: PNG,
        isPrivate: true,
        storageTarget: "private",
      });

      await send(dialect, image.id);

      // The bytes came from storage by the asset's key, at the asset's target.
      expect(storage.reads).toEqual([{ target: "private", key: image.storageKey }]);
      const [request] = api.requests;
      expect(request!.file!.bytes.equals(PNG)).toBe(true);
      // Nothing the messenger was given is an address it could fetch from us.
      const handed = JSON.stringify(request!.params);
      expect(handed).not.toMatch(/https?:\/\//);
      expect(handed).not.toContain(image.storageKey);
      expect(request!.params).not.toHaveProperty("photo");
    });

    it("what is not an image the messenger shows as one is sent as a document", async () => {
      const file = await asset({ mimeType: "application/pdf", bytes: PDF });
      await send(dialect, file.id, { media: { assetId: file.id, caption: "The contract" } });
      const [request] = api.requests;
      expect(request!.method).toBe("sendDocument");
      expect(request!.file).toMatchObject({ field: "document", mimeType: "application/pdf" });
      expect(request!.params).toMatchObject({ caption: "The contract" });
    });

    it("🔒 an asset the scan has not cleared is sent to nobody, and its bytes are not read", async () => {
      for (const scanStatus of ["INFECTED", "PENDING"] as const) {
        const file = await asset({ mimeType: "image/png", bytes: PNG, scanStatus });
        const refused = await send(dialect, file.id).then(
          () => null,
          (error: unknown) => error,
        );
        expect(refused).toBeInstanceOf(ChannelSendError);
        expect((refused as InstanceType<typeof ChannelSendError>).failureClass).toBe("terminal");
      }
      expect(storage.reads).toEqual([]);
      expect(api.requests).toEqual([]);
    });

    it("an asset that is gone, or larger than the messenger takes, ends the delivery and is not retried", async () => {
      const huge = await asset({
        mimeType: "application/pdf",
        bytes: PDF,
        sizeBytes: 60 * 1024 * 1024,
      });
      for (const id of ["no-such-asset", huge.id]) {
        await expect(send(dialect, id)).rejects.toMatchObject({ failureClass: "terminal" });
      }
      expect(api.requests).toEqual([]);
    });
  },
);
