#!/usr/bin/env node
//
// Database provisioning for the worktree scripts (M30 T30.7).
//
//   node scripts/worktree/db.mjs create qc_wt1 qc_wt1_test
//   node scripts/worktree/db.mjs drop   qc_wt1 qc_wt1_test
//
// `drop` removes the named databases **and** anything whose name starts with
// one of them, because the sharded suite clones `<test_db>_tpl` into
// `<test_db>_w1..N` — a fixed list would go stale the moment TEST_WORKERS
// changes and would leave orphan databases behind.
//
// This exists instead of `psql` because Postgres runs in a container here and
// the host has no client installed. `pg` is already a dependency, so the
// scripts work on any machine that can run the project at all.
import pg from "pg";

const [, , command, ...names] = process.argv;

if (!command || names.length === 0) {
  console.error("usage: db.mjs <create|drop> <name...>");
  process.exit(2);
}

// Postgres identifiers cannot be parameterized, so anything interpolated into
// DDL is checked first — the same rule as test/setup/workers.ts.
for (const name of names) {
  if (!/^[A-Za-z0-9_]+$/.test(name)) {
    console.error(`refusing to use an unsafe database name: ${name}`);
    process.exit(2);
  }
}

const client = new pg.Client({
  host: process.env.PGHOST ?? "localhost",
  port: Number(process.env.PGPORT ?? 5435),
  user: process.env.PGUSER ?? "postgres",
  password: process.env.PGPASSWORD ?? "postgres",
  database: "postgres",
});

await client.connect();

try {
  if (command === "create") {
    for (const name of names) {
      const { rowCount } = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [
        name,
      ]);
      if (rowCount) {
        console.log(`    exists ${name}`);
        continue;
      }
      await client.query(`CREATE DATABASE "${name}"`);
      console.log(`    create ${name}`);
    }
  } else if (command === "drop") {
    const { rows } = await client.query("SELECT datname FROM pg_database ORDER BY datname");
    const doomed = rows
      .map((r) => r.datname)
      .filter((datname) => names.some((n) => datname === n || datname.startsWith(`${n}_`)));
    for (const datname of doomed) {
      await client.query(`DROP DATABASE IF EXISTS "${datname}" WITH (FORCE)`);
      console.log(`    drop ${datname}`);
    }
    if (doomed.length === 0) console.log("    nothing to drop");
  } else {
    console.error(`unknown command: ${command}`);
    process.exit(2);
  }
} finally {
  await client.end();
}
