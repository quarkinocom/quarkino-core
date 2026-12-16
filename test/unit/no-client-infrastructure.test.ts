import { readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { matchesIn } from "../../scripts/neutrality/lib.js";
import { DENYLIST, PRIVATE_SOURCE } from "../../scripts/neutrality/policy.js";
import { trackedFiles } from "../helpers/tracked-files.js";

/**
 * The core deploys to its own infrastructure, and to nobody else's (#529).
 *
 * Quarkino Core and the client's backend are permanently separate repositories.
 * That separation was documented and unenforced, and it had already failed:
 * `DEPLOY-STAGE.md` — the file a person opens when they are in a hurry to
 * deploy — told them to `rsync --delete` this working tree over the CLIENT's
 * live stage box, named there by address.
 *
 * The de-brand (#121) made that harder to notice rather than safer: it rewrote
 * the hostname to `example.com` and left the address, so the runbook read as a
 * neutral template while still pointing at somebody else's server. A rename
 * that drops the name but keeps the address removes the warning, not the
 * danger.
 *
 * The client's host, its application directory and its storage bucket are
 * client IDENTITY, and since M69 `neutrality:check` owns identity: the three
 * are terms of `scripts/neutrality/policy.ts` — the one file that may write
 * them — and the pins below fail if a term that catches one is narrowed or
 * dropped. What stays a scan here is the rule that is not about any one
 * client: never deploy by copying a working tree.
 *
 * The decision it belongs to is `docs/milestones/stage-environment-decision.md`.
 */

const TEXT = new Set([
  ".md",
  ".ts",
  ".tsx",
  ".js",
  ".mjs",
  ".cjs",
  ".json",
  ".yml",
  ".yaml",
  ".sh",
  ".prisma",
  ".sql",
  ".example",
]);

const FORBIDDEN: ReadonlyArray<{ pattern: RegExp; why: string }> = [
  {
    // A working-tree copy to a remote host: `rsync … user@host:/path`. Narrow on
    // purpose — a `root@example.com` in a fixture is an address, not a deploy.
    pattern: /\brsync\b[^\n]*\s[\w.-]+@[\w.-]+:/,
    why: "deploying by copying a working tree — deploy a built image identified by its tag, so what is running can be named afterwards",
  },
];

/** Tracked, textual files: exactly what this repository publishes. */
function trackedTextFiles(): string[] {
  return trackedFiles().filter((path) => TEXT.has(extname(path)) || path.endsWith("Dockerfile"));
}

describe("the core deploys to nobody else's infrastructure (#529)", () => {
  const files = trackedTextFiles();

  it("finds the tracked files at all — the check itself must not rot", () => {
    expect(files.length).toBeGreaterThan(300);
  });

  it.each([
    ["the client's stage host", "client-host"],
    ["the client's application directory on that host", "brand-abbreviation"],
    ["the client's object-storage bucket, as an S3 value", "brand-name"],
  ])("leaves %s to neutrality:check (term `%s`)", (_, id) => {
    const term = DENYLIST.find((each) => each.id === id);
    // The terms that name somebody live in a private file; without it only the public ones are checked.
    if (!term && PRIVATE_SOURCE === "none") return;
    expect(term, `no term ${id} in scripts/neutrality/policy.ts`).toBeDefined();
    for (const spelling of [term!.sample, ...(term!.history ?? [])]) {
      expect(
        matchesIn(spelling, [term!]),
        `${id} no longer catches ${id}'s own spelling`,
      ).toHaveLength(1);
    }
  });

  it.each(FORBIDDEN)("does not contain $pattern", ({ pattern, why }) => {
    const hits: string[] = [];
    for (const file of files) {
      // This file names the patterns on purpose; it is the rule, not a breach.
      if (file.endsWith("no-client-infrastructure.test.ts")) continue;
      const source = readFileSync(join(process.cwd(), file), "utf8");
      for (const [index, line] of source.split("\n").entries()) {
        if (pattern.test(line)) hits.push(`  ${file}:${index + 1}  ${line.trim().slice(0, 120)}`);
      }
    }
    expect(hits, `${hits.length} occurrence(s) — ${why}\n${hits.join("\n")}`).toEqual([]);
  });
});
