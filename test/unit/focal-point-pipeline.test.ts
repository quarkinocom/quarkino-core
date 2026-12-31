import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  CENTRE,
  gravityFor,
  processImage,
  type FocalPoint,
} from "../../src/services/media/image-pipeline.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";

/**
 * The focal point, where it is actually spent (M60 T60.8 AC 1, AC 2).
 *
 * ## Why this asserts on pixels
 *
 * The breakdown's test note is the whole design of this file: *a test that
 * asserts the arguments handed to `sharp` passes against a resize that ignores
 * them*. And it would have — `RenditionSpec.height` was declared and silently
 * dropped by `renderVariant` until this task (#732), so a suite that checked
 * "we passed `position: west`" was green for two milestones while the crop it
 * described never happened. So: a marker is painted at a known place in the
 * source, and the assertion is whether that marker survives into the output.
 *
 * Scenario-first:
 *   FP1. 🎨 AC 1 — a hotspot over the marker keeps the marker in a square
 *        rendition, and the centre — the behaviour without one — loses it. Both
 *        directions, because "the marker is present" alone is also what a crop
 *        that ignored the hotspot would produce for a centred subject.
 *   FP2. AC 2 — a width-only rendition is byte-identical to the committed
 *        fixture, WITH a hotspot set and without. Nothing about a rendition
 *        that preserves the aspect ratio depends on where the subject is, and
 *        every thumbnail on every existing instance was produced by that path.
 *   FP3. the gravity mapping, at the boundaries it is defined by.
 */

const FIXTURES = fileURLToPath(new URL("../fixtures/media/", import.meta.url));

/**
 * The source is a COMMITTED file, not one built here.
 *
 * A source rebuilt at test time would move the moment `sharp`'s PNG encoder
 * changed, and the fixture it is compared against would not — so AC 2 would
 * fail for a reason that has nothing to do with this pipeline. Both halves are
 * pinned or neither is.
 */
function source(): Promise<Buffer> {
  return readFile(`${FIXTURES}focal-source.png`);
}

/** The marker's centre, as fractions: 800×400, a 48px square at (72,176). */
const MARKER: FocalPoint = { x: 96 / 800, y: 200 / 400 };

function memoryStorage() {
  const objects = new Map<string, Buffer>();
  const storage = {
    put: async ({ body, key }: { body: Buffer; contentType: string; key?: string }) => {
      const storageKey = key ?? `media/original-${body.length}`;
      objects.set(storageKey, body);
      return storageKey;
    },
    publicUrl: (key: string) => `/media/${key}`,
  } as unknown as MediaStorage;
  return { storage, objects };
}

async function render(
  renditions: Record<string, { width?: number; height?: number; quality?: number }>,
  focal?: FocalPoint,
): Promise<Record<string, Buffer>> {
  const { storage, objects } = memoryStorage();
  const result = await processImage(
    { body: await source(), contentType: "image/png", renditions, ...(focal ? { focal } : {}) },
    storage,
  );
  return Object.fromEntries(
    Object.entries(result.variants).map(([name, variant]) => [name, objects.get(variant.key)!]),
  );
}

/**
 * How much of the output is the marker's red, as a fraction of its pixels.
 *
 * A tolerance rather than an equality: the rendition is lossy WebP, so the
 * marker's exact `#dc1e1e` does not survive the encoder. What survives is a
 * region that is strongly red — which is the claim being made anyway.
 */
async function redFraction(webp: Buffer): Promise<number> {
  const { data, info } = await sharp(webp).raw().toBuffer({ resolveWithObject: true });
  let red = 0;
  for (let i = 0; i < data.length; i += info.channels) {
    if (data[i]! > 150 && data[i + 1]! < 110 && data[i + 2]! < 110) red += 1;
  }
  return red / (info.width * info.height);
}

describe("FP1 — 🎨 AC 1: the crop keeps the hotspot", () => {
  it("a hotspot on the marker keeps it; the centre, which is today's behaviour, crops it away", async () => {
    // 800×400 down to a 200×200 square: the crop window is 400 source pixels
    // wide. Anchored west it is x∈[0,400) and contains the marker at x≈96;
    // anchored centre it is x∈[200,600) and cannot.
    const withHotspot = await render({ square: { width: 200, height: 200 } }, MARKER);
    const centred = await render({ square: { width: 200, height: 200 } }, CENTRE);

    // Asserted on the PIXELS of the output, not on what was passed to `sharp`.
    expect(await redFraction(withHotspot.square!)).toBeGreaterThan(0.01);
    expect(await redFraction(centred.square!)).toBeLessThan(0.001);

    // And the box really is the box that was asked for — a "crop" that returned
    // the whole image scaled down would also contain the marker.
    const meta = await sharp(withHotspot.square!).metadata();
    expect([meta.width, meta.height]).toEqual([200, 200]);
  });

  it("no hotspot at all behaves as the centre — absent is not a licence to guess", async () => {
    const none = await render({ square: { width: 200, height: 200 } });
    expect(await redFraction(none.square!)).toBeLessThan(0.001);
  });
});

describe("FP2 — AC 2: width-only renditions do not move", () => {
  it("matches the committed fixture byte for byte, with and without a hotspot", async () => {
    const expected = await readFile(`${FIXTURES}focal-card-width-only.webp`);

    // The fixture is a cut at 80, which was the only quality there was.
    const plain = await render({ card: { width: 600, quality: 80 } });
    expect(plain.card).toEqual(expected);

    // The one that matters: setting a hotspot must not re-encode a rendition
    // that never crops. If it did, `setFocalPoint` on one asset would rewrite
    // every thumbnail on the instance the first time an operator used it.
    const anchored = await render({ card: { width: 600, quality: 80 } }, MARKER);
    expect(anchored.card).toEqual(expected);
  });
});

describe("FP3 — the gravity mapping", () => {
  it("maps a hotspot to the nearest of the nine points, and the middle band to centre", () => {
    expect(gravityFor({ x: 0.5, y: 0.5 })).toBe("centre");
    expect(gravityFor({ x: 0.1, y: 0.5 })).toBe("west");
    expect(gravityFor({ x: 0.9, y: 0.5 })).toBe("east");
    expect(gravityFor({ x: 0.5, y: 0.1 })).toBe("north");
    expect(gravityFor({ x: 0.5, y: 0.9 })).toBe("south");
    expect(gravityFor({ x: 0.1, y: 0.1 })).toBe("northwest");
    expect(gravityFor({ x: 0.9, y: 0.9 })).toBe("southeast");
    // The corners of the range are still points, not errors: 0 and 1 are inside
    // what the schema accepts, so they have to mean something here.
    expect(gravityFor({ x: 0, y: 1 })).toBe("southwest");
  });

  it("returns a position `sharp` accepts — a typo would be a runtime throw, not a wrong crop", async () => {
    const positions = new Set<string>();
    for (const x of [0, 0.5, 1]) for (const y of [0, 0.5, 1]) positions.add(gravityFor({ x, y }));
    expect(positions.size).toBe(9);
    for (const position of positions) {
      await expect(
        sharp(await source())
          .resize({ width: 50, height: 50, fit: "cover", position })
          .webp()
          .toBuffer(),
      ).resolves.toBeInstanceOf(Buffer);
    }
  });
});
