import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const DIR = join(import.meta.dirname, "../../docs/admin-panel");
const files = readdirSync(DIR).filter((name) => name.endsWith(".md"));

describe("the admin panel's pages name only what exists here (#88)", () => {
  it("reads the pages it polices", () => {
    expect(files).toContain("foundation.md");
  });

  it("🔴 #88: no page claims a contract version the document does not have", () => {
    const document = JSON.parse(readFileSync(join(DIR, "../endpoints/openapi.json"), "utf8")) as {
      info: { version: string };
    };
    const claims = files.flatMap((name) =>
      [...readFileSync(join(DIR, name), "utf8").matchAll(/contract (\d+\.\d+\.\d+)/g)]
        .filter((match) => match[1] !== document.info.version)
        .map((match) => `${name}: contract ${match[1]}`),
    );
    expect(claims, `info.version is ${document.info.version}`).toEqual([]);
  });

  it("🔴 #88: no page cites an issue number of the previous tracker (#1000 and up)", () => {
    const old = files.flatMap((name) =>
      readFileSync(join(DIR, name), "utf8")
        .split("\n")
        .flatMap((line, at) =>
          [...line.matchAll(/#(\d{4,})\b/g)].map((match) => `${name}:${at + 1}: #${match[1]}`),
        ),
    );
    expect(old, "name the issue of this repository, or say it in words").toEqual([]);
  });
});
