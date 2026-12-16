import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The menus cap refuses BEFORE the first lookup (#938).
 *
 * The endpoint suite asserts the status and the maximum in the message, and a
 * status code cannot tell a cap that runs first from one that runs after the
 * work — which is the whole property. `GET /menus?slugs=` fans out one Redis
 * read plus up to two queries per slug on a public, unauthenticated route, so
 * an uncapped list was an amplification of one address's rate budget against a
 * connection pool a worktree sizes at five. A bound that is applied after the
 * fan-out reports the problem instead of preventing it.
 *
 * So this file doubles both doors a lookup can go through and counts the calls.
 * It is its own file because those doubles would otherwise answer every other
 * menu scenario in the suite.
 */

const cache = vi.hoisted(() => ({
  getCachedMenu: vi.fn(async () => null),
  setCachedMenu: vi.fn(async () => {}),
}));
vi.mock("../../src/lib/cache/menu-cache.js", () => cache);

const repository = vi.hoisted(() => ({
  findMenuBySlug: vi.fn(async () => null),
  listItems: vi.fn(async () => []),
}));
vi.mock("../../src/repositories/menu/menu.repository.js", () => repository);

const { MAX_MENU_SLUGS, getPublicMenus } =
  await import("../../src/services/menu/menu-read.service.js");
const { AppError } = await import("../../src/utils/app-error.js");

const slugs = (count: number) => Array.from({ length: count }, (_, index) => `menu-${index}`);

describe("the menus cap (#938)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("refuses one over the cap, and touches neither the cache nor the database", async () => {
    const error = await getPublicMenus(slugs(MAX_MENU_SLUGS + 1), "http://x").catch(
      (thrown: unknown) => thrown,
    );

    expect(error).toBeInstanceOf(AppError);
    expect((error as InstanceType<typeof AppError>).statusCode).toBe(400);
    expect((error as InstanceType<typeof AppError>).messageKey).toBe("menu.too_many_slugs");
    expect((error as InstanceType<typeof AppError>).messageParams).toEqual({
      max: MAX_MENU_SLUGS,
    });

    expect(cache.getCachedMenu, "not one cache read").not.toHaveBeenCalled();
    expect(repository.findMenuBySlug, "not one query").not.toHaveBeenCalled();
    expect(repository.listItems).not.toHaveBeenCalled();
  });

  it("does the work at exactly the cap, so the refusal above is about the bound", async () => {
    // The control. Without it, a service that refused EVERYTHING would pass the
    // scenario above — and "nothing was looked up" would be true for the wrong
    // reason.
    await expect(getPublicMenus(slugs(MAX_MENU_SLUGS), "http://x")).resolves.toEqual({});
    expect(cache.getCachedMenu).toHaveBeenCalledTimes(MAX_MENU_SLUGS);
    expect(repository.findMenuBySlug).toHaveBeenCalledTimes(MAX_MENU_SLUGS);
  });

  it("counts DISTINCT slugs, because the work is what is bounded", async () => {
    const repeated = Array.from({ length: MAX_MENU_SLUGS * 4 }, () => "header");
    await expect(getPublicMenus(repeated, "http://x")).resolves.toEqual({});
    expect(cache.getCachedMenu, "forty copies of one slug is one lookup").toHaveBeenCalledTimes(1);
  });

  it("does nothing at all for an empty list, rather than reading every menu", async () => {
    await expect(getPublicMenus([], "http://x")).resolves.toEqual({});
    await expect(getPublicMenus([""], "http://x")).resolves.toEqual({});
    expect(repository.findMenuBySlug).not.toHaveBeenCalled();
  });
});
