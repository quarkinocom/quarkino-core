import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The committed API collection contains nothing real (#25 AC3, M49 T49.10).
 *
 * The collection is a **disclosure surface**. It is committed, it names every
 * endpoint the system has, and it is the most inviting place in the repository
 * to paste a working token — because a request that works is more useful than
 * one that does not, and the person pasting it is trying to be helpful.
 *
 * So this looks for the SHAPES rather than for a list of known strings. A list
 * of known strings only ever contains the secrets somebody already thought of,
 * and the one that leaks is by definition the one nobody listed.
 */
const ROOT = join(process.cwd(), "docs", "endpoints", "collection");

/**
 * Hosts that may appear, each because it is documentation rather than a target.
 * A production host in a committed collection tells a reader where to point 623
 * requests.
 */
const ALLOWED_HOSTS = new Set(["localhost", "127.0.0.1", "www.usebruno.com"]);

const PATTERNS: { name: string; re: RegExp }[] = [
  // A JWT. Three base64url segments, and the first always starts `eyJ` because
  // `{"alg"` encodes to it — which makes this the one credential shape that
  // cannot hide.
  { name: "a JWT", re: /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/ },
  // `Bearer` followed by anything long enough to be real. A placeholder is
  // short, or is a `{{variable}}`, and both are excluded.
  { name: "a bearer token", re: /Bearer\s+(?!\{\{)[A-Za-z0-9._-]{20,}/i },
  // An email address. A real one is personal data whether or not it is also a
  // credential.
  { name: "an email address", re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/ },
  // A secret assigned a literal value rather than a variable.
  {
    name: "a secret with a literal value",
    re: /\b(secret|password|api[_-]?key|private[_-]?key)\b\s*[:=]\s*(?!\{\{)[^\s{][^\s]{7,}/i,
  },
  // Stripe's own key shapes: unmistakable, and the ones most likely to be
  // pasted while debugging a payment.
  { name: "a Stripe key", re: /\b(sk|rk|pk)_(live|test)_[A-Za-z0-9]{10,}/ },
];

async function collectionFiles(dir: string): Promise<{ path: string; text: string }[]> {
  const out: { path: string; text: string }[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await collectionFiles(full)));
    else out.push({ path: full, text: await readFile(full, "utf8") });
  }
  return out;
}

describe("the committed API collection is free of anything real", () => {
  it("🔒 AC3 — contains no credential, no address and no production host", async () => {
    const files = await collectionFiles(ROOT);
    // The premise. Without it, deleting the collection would make every
    // assertion below vacuously true and this file would go on passing.
    expect(files.length, "the collection is missing entirely").toBeGreaterThan(600);

    const findings: string[] = [];
    for (const { path, text } of files) {
      for (const { name, re } of PATTERNS) {
        const hit = re.exec(text);
        if (hit) findings.push(`${path}: ${name} — ${hit[0].slice(0, 60)}`);
      }
      for (const [, host] of text.matchAll(/https?:\/\/([A-Za-z0-9.-]+)/g)) {
        if (host && !ALLOWED_HOSTS.has(host)) findings.push(`${path}: the host ${host}`);
      }
    }
    expect(
      findings,
      "the API collection is committed and published. Remove these, and put real values in " +
        `Bruno's own environment settings instead:\n  ${findings.join("\n  ")}`,
    ).toEqual([]);
  });

  it("🔒 AC2 — every token in the environment is a placeholder", async () => {
    const env = await readFile(join(ROOT, "environments", "local.bru"), "utf8");
    for (const line of env.split("\n")) {
      const match = /^\s*(\w*[Tt]oken\w*|\w*[Ss]ignature\w*)\s*:\s*(.+)$/.exec(line);
      if (!match?.[2]) continue;
      // A placeholder says what to do. Anything that looks like a value is a
      // value somebody pasted.
      expect(match[2], `${match[1]} carries something that is not a placeholder`).toMatch(
        /^(paste|replace|your|<)/i,
      );
    }
    expect(env).toContain("baseUrl: http://localhost:4000");
  });
});
