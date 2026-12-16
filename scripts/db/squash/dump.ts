import { execFileSync } from "node:child_process";
import { databaseName } from "../../db-check/database.js";
import { assertSquashDatabase } from "./guard.js";

/**
 * `pg_dump --schema-only` of a squash database, run inside the Postgres
 * container through `docker exec` (M73 T73.5): the host and CI's `node:24`
 * image have no `pg_dump`, and the container's matches the server. It connects
 * over the container's own socket, so no password crosses a command line.
 *
 * Evidence for the merge request only; no permanent test needs it (AC11).
 */

/** The container publishing the database's port. */
export function containerFor(url: string): string {
  const port = new URL(url).port || "5432";
  const names = execFileSync(
    "docker",
    ["ps", "--filter", `publish=${port}`, "--format", "{{.Names}}"],
    {
      encoding: "utf8",
    },
  )
    .split("\n")
    .filter(Boolean);
  if (names.length !== 1) {
    throw new Error(
      `squash: ${names.length === 0 ? "no container publishes" : "more than one container publishes"} port ${port}; ` +
        "pass --container <name>",
    );
  }
  return names[0]!;
}

export function pgDump(url: string, container = containerFor(url)): string {
  assertSquashDatabase(url);
  const user = decodeURIComponent(new URL(url).username) || "postgres";
  return execFileSync(
    "docker",
    [
      "exec",
      container,
      "pg_dump",
      "--schema-only",
      "--no-owner",
      "--no-privileges",
      "--username",
      user,
      "--dbname",
      databaseName(url),
    ],
    { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] },
  );
}
