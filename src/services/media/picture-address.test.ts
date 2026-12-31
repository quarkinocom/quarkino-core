import { describe, expect, it } from "vitest";
import { cutPath, cutVersion, pictureName, versionIn } from "./picture-address.js";

const cut = { key: "media/a/card.webp", url: "", width: 600, height: 400 };
const centred = { focalX: null, focalY: null };

describe("pictureName", () => {
  const named = (originalName: string, title: unknown = {}) => pictureName({ originalName, title });

  it("is the title, in the first of its languages, else the file's name", () => {
    expect(named("IMG_1.jpg", { fa: "گلدان آبی", en: "Blue  vase!" })).toBe("blue-vase");
    expect(named("IMG_1.jpg", { fa: "گلدان آبی" })).toBe("گلدان-آبی");
    expect(named("IMG_1.jpg", { en: " " })).toBe("img-1");
    expect(named("two.part.name.PNG")).toBe("two-part-name");
    expect(named("....")).toBe("");
  });

  it("is cut by character, so an address can always be written, within the router's bound", () => {
    const name = named("𠮷".repeat(200));
    expect([...name]).toHaveLength(50);
    for (const long of [name, named("漢".repeat(200))]) {
      expect(() => encodeURIComponent(long)).not.toThrow();
    }
    expect(
      `${encodeURIComponent(named("漢".repeat(200)))}-0123456789abcdef.webp`.length,
    ).toBeLessThan(512);
  });
});

describe("cutVersion and cutPath", () => {
  it("🔴 moves with the bytes, the size and the focal point, and with nothing else", () => {
    const versions = [
      cutVersion(centred, cut),
      cutVersion(centred, { ...cut, digest: "a" }),
      cutVersion(centred, { ...cut, digest: "b" }),
      cutVersion(centred, { ...cut, width: 601 }),
      cutVersion({ focalX: "0.5", focalY: "0.5" }, cut),
    ];
    expect(new Set(versions).size).toBe(versions.length);
    expect(cutVersion(centred, { ...cut, url: "elsewhere" })).toBe(versions[0]);
  });

  it("reads the version back from what it wrote, and none from any other text", () => {
    for (const name of ["blue-vase", "", "گل"]) {
      const file = decodeURIComponent(
        cutPath({ id: "a1", ...centred }, "card", cut, name)
          .split("/")
          .at(-1)!,
      );
      expect(versionIn(file)).toBe(cutVersion(centred, cut));
    }
    for (const other of [undefined, "", "blue-vase.webp", "x0123456789abcdef.webp"]) {
      expect(versionIn(other)).toBeNull();
    }
  });

  it("writes the name encoded, with the cut's own extension, and leaves an empty one out", () => {
    const at = (name: string, format?: "jpeg") =>
      cutPath({ id: "a1", ...centred }, "card", { ...cut, ...(format ? { format } : {}) }, name);
    expect(at("گل", "jpeg")).toMatch(/^\/media\/a1\/card\/%DA%AF%D9%84-[0-9a-f]{16}\.jpg$/);
    expect(at("")).toMatch(/^\/media\/a1\/card\/[0-9a-f]{16}\.webp$/);
  });
});
