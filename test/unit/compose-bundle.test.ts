import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { DATABASE_PASSWORD_KEY, ENV_SECRET_KEYS } from "../../src/lib/secrets/env-provision.js";
import { runBackupScript } from "../helpers/backup-script.js";

/**
 * The compose bundle (M74 T74.9), read as the file it is: what it publishes,
 * what waits for what, and what runs only when named. T74.10 runs the same
 * files in CI against a built image; this is what holds them between runs,
 * and it needs no Docker.
 */

const DIR = join(import.meta.dirname, "../../deploy/compose");
const read = (name: string) => readFileSync(join(DIR, name), "utf8");

interface Service {
  image?: string;
  profiles?: string[];
  entrypoint?: string[];
  command?: string[] | string;
  ports?: string[];
  depends_on?: Record<string, { condition: string }>;
  environment?: Record<string, string>;
  env_file?: string;
  volumes?: string[];
  restart?: string;
  network_mode?: string;
  healthcheck?: { disable?: boolean; test?: string[]; interval?: string };
}
const bundle = parse(read("docker-compose.yml"), { merge: true }) as {
  name?: string;
  services: Record<string, Service>;
  volumes: Record<string, unknown>;
};
const services = bundle.services;
const APP = "${QUARKINO_IMAGE:?set QUARKINO_IMAGE in .env to the image to run}";

describe("what the bundle publishes (AC4)", () => {
  it("publishes the API alone, on 127.0.0.1 unless QUARKINO_BIND_ADDRESS says otherwise", () => {
    const published = Object.entries(services)
      .filter(([, service]) => (service.ports ?? []).length > 0)
      .map(([name, service]) => [name, service.ports]);
    expect(published).toEqual([
      ["api", ["${QUARKINO_BIND_ADDRESS:-127.0.0.1}:${QUARKINO_HTTP_PORT:-4000}:4000"]],
    ]);
  });

  it("gives the secrets command no network and the bundle directory alone", () => {
    expect(services.secrets).toMatchObject({
      network_mode: "none",
      volumes: ["./:/bundle"],
      environment: { BOOTSTRAP_ENV_FILE: "/bundle/.env" },
    });
    // The file it writes may not hold the secrets yet: it is not read as env.
    expect(services.secrets!.env_file).toBeUndefined();
    expect(services.secrets!.entrypoint).toEqual([
      "node",
      "dist/cli.js",
      "secrets:bootstrap",
      "--postgres-password",
    ]);
  });

  it("writes a backup its owner alone can read, with the Postgres image, into the backups volume", () => {
    const backup = services.backup!;
    expect(backup.image).toBe(services.postgres!.image);
    const script = (backup.command as string[]).join(" ");
    expect(script).toMatch(/^sh -c umask 077 && /);
    expect(script).toContain("pg_dump --format=custom");
    expect(backup.volumes).toEqual(["backups:/backups"]);
    // `upgrade` reads it for `--backup-file`, and never writes there.
    expect(services.upgrade!.volumes).toEqual(["backups:/backups:ro"]);
  });

  it("writes them on a schedule as well, when asked to, and the two are one archive's shape", () => {
    const { backups, backup } = services;
    expect(backups!.profiles).toEqual(["backups"]);
    expect(backups!.image).toBe(services.postgres!.image);
    expect(backups!.volumes).toEqual(backup!.volumes);
    const script = (backups!.command as string[]).join(" ");
    expect(script).toContain("umask 077");
    expect(script).toContain("pg_dump --format=custom");
    // An archive is complete before it takes a kept one's name.
    expect(script).toMatch(/pg_dump [^&]+scheduled\.part && mv \/backups\/scheduled\.part/);
    expect(script).not.toMatch(/\brm\b|-delete|dropdb/);
  });

  it("🔴 waits for Postgres before the first dump, so a cold start logs no failure (#190)", () => {
    const { out, err } = runBackupScript(services.backups!.command as string[], 3);
    expect(err).not.toContain("FAILED");
    expect(out.trim().split("\n")).toEqual([
      "waiting for Postgres",
      expect.stringMatching(/^backup written: /),
    ]);
    // Postgres that never answers is still said, rather than waited for in silence.
    expect(runBackupScript(services.backups!.command as string[], 1000).err).toContain(
      "backup FAILED",
    );
  });
});

describe("what waits for what (AC3, AC5)", () => {
  it("starts the API and the worker only once `upgrade` exited 0, and `upgrade` once the stores are healthy", () => {
    for (const name of ["api", "worker"]) {
      expect(services[name]!.depends_on, name).toEqual({
        postgres: { condition: "service_healthy" },
        redis: { condition: "service_healthy" },
        upgrade: { condition: "service_completed_successfully" },
      });
    }
    expect(services.upgrade!.depends_on).toEqual({
      postgres: { condition: "service_healthy" },
      redis: { condition: "service_healthy" },
    });
  });

  it("runs `upgrade` on every `up`, and install, secrets and the backups only when named", () => {
    // A dependency on a service behind an inactive profile is refused by
    // Compose, so the one the API waits for can have none.
    const profiled = Object.entries(services)
      .filter(([, service]) => service.profiles)
      .map(([name, service]) => [name, service.profiles]);
    expect(profiled).toEqual([
      ["install", ["install"]],
      ["secrets", ["secrets"]],
      ["backup", ["backup"]],
      ["backups", ["backups"]],
    ]);
    for (const name of ["upgrade", "install", "secrets", "backup"]) {
      expect(services[name]!.restart, name).toBe("no");
    }
  });

  it("runs the CLI's own commands, with arguments given to `run` appended", () => {
    expect(services.upgrade).toMatchObject({
      entrypoint: ["node", "dist/cli.js", "upgrade"],
      command: [],
    });
    expect(services.install).toMatchObject({
      entrypoint: ["node", "dist/cli.js", "install"],
      command: [],
    });
    expect(services.worker!.command).toEqual(["node", "dist/worker.js"]);
    expect(services.worker!.healthcheck?.test).toEqual(["CMD", "node", "dist/worker/health.js"]);
  });
});

describe("one image, one database, one queue", () => {
  it("runs every application service on QUARKINO_IMAGE, with the stores the bundle decides", () => {
    for (const name of ["upgrade", "api", "worker", "install"]) {
      const service = services[name]!;
      expect(service.image, name).toBe(APP);
      expect(service.env_file, name).toBe(".env");
      expect(service.environment, name).toEqual({
        NODE_ENV: "production",
        DATABASE_URL:
          "postgresql://${POSTGRES_USER:-quarkino}:${POSTGRES_PASSWORD:-}@postgres:5432/${POSTGRES_DB:-quarkino}",
        REDIS_URL: "redis://redis:6379",
      });
    }
    expect(services.secrets!.image).toBe(APP);
  });

  it("keeps Redis's jobs: no eviction, and an append-only file", () => {
    expect(services.redis!.command).toEqual([
      "redis-server",
      "--appendonly",
      "yes",
      "--maxmemory-policy",
      "noeviction",
    ]);
    expect(services.redis!.image).toMatch(/^redis:7(-|$)/);
    expect(services.postgres!.image).toMatch(/^postgres:17(-|$)/);
  });

  it("shares one media volume between the API, the worker and the install", () => {
    for (const name of ["api", "worker", "install"]) {
      expect(services[name]!.volumes, name).toEqual(["media:/var/lib/quarkino/media"]);
    }
    expect(Object.keys(bundle.volumes).sort()).toEqual(["backups", "media", "pgdata", "redisdata"]);
  });

  it("names no project, so a stack moved onto it in the same directory keeps its volumes", () => {
    expect(bundle.name).toBeUndefined();
  });
});

describe(".env.example (AC4, AC6)", () => {
  const example = read(".env.example");
  const assigned = Object.fromEntries(
    example
      .split("\n")
      .map((line) => /^([A-Z0-9_]+)=(.*)$/.exec(line))
      .filter((match): match is RegExpExecArray => match !== null)
      .map((match) => [match[1]!, match[2]!]),
  );

  it("holds every secret the secrets command writes, empty", () => {
    for (const key of [...ENV_SECRET_KEYS, DATABASE_PASSWORD_KEY]) {
      expect(assigned[key], key).toBe("");
    }
  });

  it("holds no secret value at all, and names the image rather than pinning one", () => {
    for (const key of ["SMTP_PASS", "S3_SECRET_ACCESS_KEY", "ADMIN_PASSWORD"]) {
      expect(assigned[key] ?? "", key).toBe("");
    }
    expect(assigned.QUARKINO_IMAGE).toBe("");
    expect(assigned.QUARKINO_BIND_ADDRESS).toBe("127.0.0.1");
    // In-process media, on the volume the bundle mounts: a production boot
    // refuses to start without storage (M60 T60.7).
    expect(assigned.MEDIA_STORAGE_MODE).toBe("in_process");
    expect(assigned.MEDIA_LOCAL_ROOT).toBe("/var/lib/quarkino/media");
  });
});

describe("README.md", () => {
  const readme = read("README.md");

  it("names the five commands, the install run with --rm (AC7)", () => {
    for (const command of [
      "docker compose run --rm secrets",
      "docker compose run --rm install",
      "docker compose up -d",
      "docker compose run --rm backup",
      "docker compose run --rm upgrade --backup-file /backups/",
    ]) {
      expect(readme, command).toContain(command);
    }
    expect(readme).not.toMatch(/docker compose run (?!--rm)\S+ install/);
  });

  it("rolls back by starting the API and the worker without `upgrade`, which refuses a downgrade", () => {
    expect(readme).toContain("docker compose up -d --no-deps api worker");
  });

  it("restores into a recreated database, which `pg_restore --clean` alone does not give", () => {
    // Measured on the bundle: `--clean` left the tables an upgrade had created,
    // without the migration row that made them, and the next upgrade failed.
    expect(readme).toContain(
      `sh -c 'dropdb --force "$PGDATABASE" && createdb "$PGDATABASE" &&\n    pg_restore --exit-on-error --dbname="$PGDATABASE" /backups/<file>'`,
    );
  });
});

describe("the stage override", () => {
  it("changes the install's arguments and nothing else", () => {
    const stage = parse(read("docker-compose.stage.yml")) as {
      services: Record<string, Service>;
    };
    expect(stage).toEqual({
      services: { install: { command: ["--profile", "dev", "--allow-demo"] } },
    });
  });
});

describe(".dockerignore", () => {
  it("keeps a .env at any depth out of the image, the bundle's with it", () => {
    // Measured with a probe build: `.env` alone matches the root only, and a
    // bundle run from this checkout's deploy/compose kept its `.env` in the
    // build context, secrets and all.
    const rules = readFileSync(join(import.meta.dirname, "../../.dockerignore"), "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("#"));
    expect(rules).toEqual(expect.arrayContaining(["**/.env", "**/.env.*", "!**/.env.example"]));
    expect(rules).toContain("deploy");
    expect(rules.filter((rule) => /^\.env/.test(rule))).toEqual([]);
  });
});
