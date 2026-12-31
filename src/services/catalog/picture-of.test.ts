import { describe, expect, it } from "vitest";
import { firstImage, pictureOf } from "./catalog-view.js";

const sizes = { card: { url: "/media/a/card/a.webp?v=1", width: 600, height: 400 } };

describe("pictureOf — the picture a collection's cover and a brand's logo are answered with", () => {
  it("keeps the address and every size, and nothing else of the file", () => {
    const resolved = {
      id: "a",
      originalName: "a.png",
      url: "/media/a/webp",
      width: 900,
      height: 600,
      variants: sizes,
    };
    expect(pictureOf(resolved)).toEqual({
      url: "/media/a/webp",
      width: 900,
      height: 600,
      variants: sizes,
    });
  });

  it("an address somewhere else has no sizes, and a private file or nothing is no picture", () => {
    expect(pictureOf({ url: "https://cdn.test/a.jpg", alt: "A" })).toEqual({
      url: "https://cdn.test/a.jpg",
      alt: "A",
    });
    for (const none of [null, undefined, "x", { url: null, variants: sizes }]) {
      expect(pictureOf(none)).toBeNull();
    }
    expect(firstImage([{ image: "https://cdn.test/b.jpg" }])).toEqual({
      url: "https://cdn.test/b.jpg",
    });
  });
});
