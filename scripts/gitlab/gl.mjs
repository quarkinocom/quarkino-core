/**
 * @file scripts/gitlab/gl.mjs
 * @description Minimal GitLab REST helper shared by the issue-tracking scripts.
 *
 * Auth comes from `glab`'s own stored token so there is no second credential to manage
 * and nothing to put in the repo: `GITLAB_TOKEN` if exported, otherwise
 * `glab config get token --host <host>`.
 */

import { execFileSync } from "child_process";

export const HOST = process.env.GITLAB_HOST || "gitlab.example.com";
// quarkino/themes/quarkino-core on the company's GitLab.
export const PROJECT = process.env.GITLAB_PROJECT_ID || "689";

function token() {
  if (process.env.GITLAB_TOKEN) return process.env.GITLAB_TOKEN;
  return execFileSync("glab", ["config", "get", "token", "--host", HOST], {
    encoding: "utf8",
  }).trim();
}

/**
 * Resolved on first use, never at import (#1064).
 *
 * This was `const TOKEN = token()` at module scope, which turned importing this file into
 * an authentication. Two unit tests import `closes-audit.mjs` and `issue-status.mjs` for
 * their PURE functions — `classifyTarget`, `partitionTargets`, `resolveMilestone`, the SHA
 * parsing — and on a CI image with no `glab` and no GitLab token they threw
 * `spawnSync glab ENOENT` while the module graph was being built. Both suites collected
 * zero tests, and the gate exited 1 on every branch in the round for five days, with a
 * genuine intermittent failure sitting unexamined inside that red.
 *
 * Import-time work is not an implementation detail of a script; it is part of its
 * interface. The old interface said: you must be logged in to read my parsing rules.
 */
let cachedToken;
const authToken = () => (cachedToken ??= token());

const BASE = `https://${HOST}/api/v4`;

/** GitLab rejects a burst; a small pause keeps a few hundred writes inside the limit. */
export const pause = (ms = 120) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * One REST call, retried on a transport failure. A self-hosted GitLab behind a slow link
 * drops the odd connection, and a backfill of several hundred issues must not abort
 * halfway through because of one of them.
 */
export async function api(method, path, body, attempt = 1) {
  try {
    const res = await fetch(`${BASE}/${path}`, {
      method,
      headers: {
        "PRIVATE-TOKEN": authToken(),
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(60_000),
    });
    const text = await res.text();
    // 429/5xx are worth another try; a 4xx is our mistake and retrying hides it.
    if ((res.status === 429 || res.status >= 500) && attempt < 4) {
      await pause(1000 * attempt);
      return api(method, path, body, attempt + 1);
    }
    if (!res.ok) throw new Error(`${method} ${path} → ${res.status}: ${text.slice(0, 400)}`);
    return text ? JSON.parse(text) : null;
  } catch (err) {
    if (err?.name === "TypeError" || err?.name === "TimeoutError" || err?.cause?.code) {
      if (attempt < 4) {
        await pause(1500 * attempt);
        return api(method, path, body, attempt + 1);
      }
    }
    throw err;
  }
}

/** Every page of a listing, so a 100-item default never silently truncates a sync. */
export async function apiAll(path) {
  const out = [];
  for (let page = 1; ; page += 1) {
    const chunk = await api(
      "GET",
      `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`,
    );
    if (!chunk?.length) break;
    out.push(...chunk);
    if (chunk.length < 100) break;
  }
  return out;
}

export const project = (path) => `projects/${PROJECT}/${path}`;
