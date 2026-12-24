import sharp from "sharp";
import { prisma } from "../../database/prisma.js";
import { activeLocation, storageForTarget } from "../../lib/storage/s3-storage.js";
import { whereForOrg } from "../authz/scope.js";
import { ROOT_ORGANIZATION_ID } from "../organization/constants.js";
import { loadStorageRuntime } from "../storage/storage-runtime.service.js";

/**
 * The placeholder images a recipe names: `{"asset": "hero"}`.
 *
 * Made when a recipe first names one, and never by the install itself (#192):
 * the install used to write the rows with no file behind them, so a fresh
 * instance answered an error for its own logo. Now the bytes are stored first
 * and the row is written after them, so a row always has its files.
 *
 * An instance installed before that still holds the empty rows. A recipe that
 * names one of those writes the missing files under the keys the row already
 * has, and `quarkino doctor` reports the others.
 *
 * The images belong to the instance and not to the recipe: several recipes
 * share one, so removing a recipe leaves them in the library.
 */

/** The placeholder images, by name, with the size a layout reserves for them. */
export const PLACEHOLDER_ASSETS = [
  { name: "logo", width: 400, height: 120 },
  { name: "hero", width: 1600, height: 900 },
  { name: "product", width: 1200, height: 1500 },
] as const;

export const isPlaceholderAsset = (key: string): boolean =>
  PLACEHOLDER_ASSETS.some((placeholder) => placeholder.name === key);

type Placeholder = (typeof PLACEHOLDER_ASSETS)[number];

/** The renditions of a placeholder: what an uploaded image of that size has. */
export function placeholderVariants(checksum: string, width: number, height: number) {
  const variant = (name: string, w: number, h: number) => ({
    key: `media/${checksum}/${name}.webp`,
    url: "",
    width: w,
    height: h,
  });
  return {
    webp: variant("webp", width, height),
    thumb: variant("thumb", Math.round(width * 0.2), Math.round(height * 0.2)),
    card: variant("card", Math.round(width * 0.5), Math.round(height * 0.5)),
    full: variant("full", width, height),
  };
}

/** A plain grey picture with a frame in the middle: it says "an image goes here" in no language. */
function drawing(width: number, height: number): Buffer {
  const side = Math.round(Math.min(width, height) * 0.4);
  const x = Math.round((width - side) / 2);
  const y = Math.round((height - side) / 2);
  const stroke = Math.max(2, Math.round(side * 0.05));
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
      `<rect width="100%" height="100%" fill="#e5e7eb"/>` +
      `<g fill="none" stroke="#9ca3af" stroke-width="${stroke}" stroke-linejoin="round">` +
      `<rect x="${x}" y="${y}" width="${side}" height="${side}" rx="${stroke * 2}"/>` +
      `<path d="M${x} ${y + side * 0.8} L${x + side * 0.35} ${y + side * 0.45} L${x + side * 0.6} ${y + side * 0.7} L${x + side * 0.75} ${y + side * 0.55} L${x + side} ${y + side * 0.8}"/>` +
      `</g></svg>`,
  );
}

/** Store the original and every rendition at `location`. Returns the original's size. */
async function writeFiles(placeholder: Placeholder, location: string): Promise<number> {
  const { name, width, height } = placeholder;
  const checksum = `seed-${name}`;
  const storage = storageForTarget(location);
  const original = await sharp(drawing(width, height)).png().toBuffer();
  await storage.put({ body: original, contentType: "image/png", key: `media/${checksum}.png` });
  for (const cut of Object.values(placeholderVariants(checksum, width, height))) {
    const body = await sharp(original).resize(cut.width, cut.height).webp().toBuffer();
    await storage.put({ body, contentType: "image/webp", key: cut.key });
  }
  return original.length;
}

/**
 * The id of a placeholder, with its files in storage: found, or made now.
 * Null for a key that names no placeholder. Throws when storage refuses the
 * files, and then no row was written.
 */
export async function ensurePlaceholderAsset(key: string): Promise<string | null> {
  const placeholder = PLACEHOLDER_ASSETS.find((candidate) => candidate.name === key);
  if (!placeholder) return null;
  const checksum = `seed-${key}`;
  // Keyed by checksum with no policy: the placeholders are the install's, so
  // they live in the root organisation, and a tenant's upload that happens to
  // share a checksum is never mistaken for one.
  const existing = await prisma.asset.findFirst({
    where: { checksum, uploadPolicyId: null, ...whereForOrg("own_org", ROOT_ORGANIZATION_ID) },
    select: { id: true, storageTarget: true },
  });
  // Every row this function writes names its location, and an unstamped one
  // predates it: that is the row with no files (#192).
  if (existing?.storageTarget) return existing.id;

  // The command line has not loaded the panel's storage settings yet.
  await loadStorageRuntime();
  const location = activeLocation();
  const sizeBytes = await writeFiles(placeholder, location);
  if (existing) {
    await prisma.asset.update({
      where: { id: existing.id },
      data: { storageTarget: location, sizeBytes },
    });
    return existing.id;
  }
  const { name, width, height } = placeholder;
  const created = await prisma.asset.create({
    data: {
      organizationId: ROOT_ORGANIZATION_ID,
      checksum,
      kind: "IMAGE",
      storageKey: `media/${checksum}.png`,
      storageTarget: location,
      mimeType: "image/png",
      sizeBytes,
      width,
      height,
      originalName: `${name}.png`,
      variants: placeholderVariants(checksum, width, height),
    },
    select: { id: true },
  });
  return created.id;
}
