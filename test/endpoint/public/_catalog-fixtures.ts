import { prisma } from "../../helpers/db.js";

/**
 * The storefront's read path (M30 T30.9, #578).
 *
 * The fixtures live beside the tests rather than in `test/helpers` because they
 * encode this bundle's own reading of what "published" means, and that reading
 * is the thing most likely to be wrong. See `scheduled()` below.
 */

let seq = 0;
const uid = () => `${(seq += 1)}-${Math.random().toString(36).slice(2, 8)}`;

export interface CatalogIds {
  productTypeId: string;
  brandTypeId: string;
  collectionTypeId: string;
  brandId: string;
}

export async function catalogIds(): Promise<CatalogIds> {
  const [product, brand, collection] = await Promise.all([
    prisma.contentType.findUniqueOrThrow({ where: { key: "product" } }),
    prisma.contentType.findUniqueOrThrow({ where: { key: "brand" } }),
    prisma.contentType.findUniqueOrThrow({ where: { key: "collection" } }),
  ]);
  const works = await prisma.entry.create({
    data: {
      contentTypeId: brand.id,
      title: "Example Works",
      slug: "example-works",
      locale: "en",
      status: "PUBLISHED",
      publishedAt: new Date(),
      data: {},
    },
  });
  return {
    productTypeId: product.id,
    brandTypeId: brand.id,
    collectionTypeId: collection.id,
    brandId: works.id,
  };
}

export interface ProductInput {
  slug: string;
  title?: string;
  priceCents?: number;
  compareAtCents?: number;
  color?: string;
  material?: string;
  availability?: string;
  featured?: boolean;
  brandId?: string;
  /** Any other key of the product's document: a field a test declared itself. */
  data?: Record<string, string>;
}

export async function publishedProduct(ids: CatalogIds, input: ProductInput) {
  return prisma.entry.create({
    data: {
      contentTypeId: ids.productTypeId,
      title: input.title ?? input.slug,
      slug: input.slug,
      locale: "en",
      status: "PUBLISHED",
      publishedAt: new Date(),
      data: {
        brand: input.brandId ?? ids.brandId,
        price_cents: input.priceCents ?? 100_000,
        availability: input.availability ?? "in_stock",
        ...(input.compareAtCents ? { compare_at_cents: input.compareAtCents } : {}),
        ...(input.color ? { color: input.color } : {}),
        ...(input.material ? { material: input.material } : {}),
        ...(input.featured ? { featured: true } : {}),
        ...input.data,
      },
    },
  });
}

/** Never published. The simplest thing that must not be visible. */
export async function draftProduct(ids: CatalogIds, input: ProductInput) {
  const row = await publishedProduct(ids, input);
  return prisma.entry.update({
    where: { id: row.id },
    data: { status: "DRAFT", publishedAt: null },
  });
}

/**
 * A product scheduled for a future launch — and it is a DRAFT.
 *
 * 🔴 Read this before writing a test about scheduled visibility. Scheduling in
 * this codebase is `scheduledPublishAt` plus a sweep that flips `status` when
 * the date falls due (`content-schedule.service.ts`). It is NOT a
 * `publishedAt > now` row that public reads filter out.
 *
 * That matters because the obvious fixture — `status: "PUBLISHED"` with
 * `publishedAt` set to tomorrow — is served by the catalog in full: it appears
 * in the list, is counted in the facets, is listed under its brand and answers
 * 200 on detail. That looks exactly like an embargo leak and it is not one:
 * every public predicate in this codebase gates on `status`, `publishedAt` is
 * not writable through any body schema, and `publishEntry` always stamps
 * `new Date()`. The state is unreachable through the API, so the "leak" is a
 * property of a row only a test could write.
 *
 * The real scheduled state is this one, and it is correctly invisible.
 */
export async function scheduledProduct(ids: CatalogIds, input: ProductInput, when: Date) {
  const row = await publishedProduct(ids, input);
  return prisma.entry.update({
    where: { id: row.id },
    data: { status: "DRAFT", publishedAt: null, scheduledPublishAt: when },
  });
}

export async function publishedBrand(ids: CatalogIds, title: string) {
  return prisma.entry.create({
    data: {
      contentTypeId: ids.brandTypeId,
      title,
      slug: `brand-${uid()}`,
      locale: "en",
      status: "PUBLISHED",
      publishedAt: new Date(),
      data: {},
    },
  });
}

export async function publishedCollection(ids: CatalogIds, slug: string, title = slug) {
  return prisma.entry.create({
    data: {
      contentTypeId: ids.collectionTypeId,
      title,
      slug,
      locale: "en",
      status: "PUBLISHED",
      publishedAt: new Date(),
      data: {},
    },
  });
}

/** A customer group with its own price list, and a member of it. */
export async function priceListMember(userId: string, entryId: string, amountMinor: number) {
  const key = uid();
  const group = await prisma.customerGroup.create({
    data: {
      key: `wholesale-${key}`,
      name: "Wholesale",
      sortOrder: 10,
      priceDisplayMode: "INCLUSIVE",
    },
  });
  const list = await prisma.priceList.create({
    data: {
      key: `wholesale-eur-${key}`,
      name: "Wholesale (EUR)",
      currencyCode: "EUR",
      groupId: group.id,
      priority: 10,
    },
  });
  const price = await prisma.entryPrice.create({
    data: { entryId, currencyCode: "EUR", priceListId: list.id, amountMinor },
  });
  await prisma.userCustomerGroup.create({ data: { userId, groupId: group.id } });
  return { group, list, price };
}
