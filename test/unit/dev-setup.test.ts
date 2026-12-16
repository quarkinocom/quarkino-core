import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

/**
 * A fresh checkout's first run, as `docs/building-a-project.md` and the
 * README write it, held to the files it runs (#1456, met by the fork trial,
 * M82 T82.8): the development stack's published ports, the URLs
 * `.env.example` hands the app, and the order of the commands.
 *
 * On v2.0.0-rc.1 the trial stopped three times in the first five minutes: a
 * `git checkout -b main` the clone already had a `main` for, a seed run before
 * any Prisma client existed, and a compose file whose fixed ports another
 * stack on the machine held, while `.env.example` pointed at 5432 and 6379,
 * where whatever PostgreSQL answered would have been migrated.
 */

const ROOT = join(import.meta.dirname, "../..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

const COMPOSE = parse(read("docker-compose.yml")) as {
  services: Record<string, { ports: string[] }>;
};
const ENV_EXAMPLE = read(".env.example");
const GUIDE = read("docs/building-a-project.md");

/** `"${DEV_X_PORT:-5435}:5432"` → the variable and its default host port. */
function published(service: string): { variable: string; port: number } {
  const ports = COMPOSE.services[service]!.ports;
  expect(ports, service).toHaveLength(1);
  const match = /^\$\{(DEV_[A-Z]+_PORT):-(\d+)\}:\d+$/.exec(ports[0]!);
  expect(
    match,
    `${service} publishes ${ports[0]}: a port a second checkout cannot move`,
  ).not.toBeNull();
  return { variable: match![1]!, port: Number(match![2]) };
}

const envValue = (key: string): string => {
  const line = ENV_EXAMPLE.split("\n").find((candidate) => candidate.startsWith(`${key}=`));
  if (!line) throw new Error(`.env.example has no ${key}`);
  return line.slice(key.length + 1);
};

describe("the development stack and .env.example agree", () => {
  it("DATABASE_URL points at the PostgreSQL docker-compose.yml publishes, and the port can move", () => {
    const postgres = published("postgres");
    expect(postgres.variable).toBe("DEV_POSTGRES_PORT");
    expect(new URL(envValue("DATABASE_URL")).port).toBe(String(postgres.port));
    expect(ENV_EXAMPLE).toContain(`# DEV_POSTGRES_PORT=${postgres.port}`);
  });

  it("REDIS_URL points at the Redis docker-compose.yml publishes, and the port can move", () => {
    const redis = published("redis");
    expect(redis.variable).toBe("DEV_REDIS_PORT");
    expect(new URL(envValue("REDIS_URL")).port).toBe(String(redis.port));
    expect(ENV_EXAMPLE).toContain(`# DEV_REDIS_PORT=${redis.port}`);
  });

  it("the test harness's default database is on the same port", () => {
    const harness = /postgresql:\/\/[^"]*localhost:(\d+)\/quarkino_core_test/.exec(
      read("test/setup/global-setup.ts"),
    );
    expect(harness?.[1]).toBe(String(published("postgres").port));
  });
});

describe("the guide's first commands run in a fresh clone, in the order written", () => {
  it("makes `main` at the release whether or not the clone has one", () => {
    // A clone has a `main` already; `checkout -b main` refuses there.
    expect(GUIDE).not.toMatch(/git checkout -b main /);
    expect(GUIDE).toMatch(/git switch -C main v\d+\.\d+\.\d+/);
  });

  it("generates the Prisma client before anything that imports it", () => {
    const firstRun = GUIDE.slice(GUIDE.indexOf("docker compose up -d"));
    const at = (command: string) => {
      const index = firstRun.indexOf(command);
      expect(index, command).toBeGreaterThan(-1);
      return index;
    };
    expect(at("npm run prisma:generate")).toBeLessThan(at("npm run prisma:deploy"));
    expect(at("npm run prisma:generate")).toBeLessThan(at("npm run prisma:seed"));
  });
});
