import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { envSchema } from "../../src/config/env.schema.js";
import { runBackupScript } from "../helpers/backup-script.js";
import { ENV_SECRET_KEYS } from "../../src/lib/secrets/env-provision.js";

/**
 * The Dokploy stack (deploy/dokploy, M75 T75.3): the Compose bundle for Docker
 * Swarm, which has no `depends_on` conditions and no one-off services. What
 * this holds is what replaces them: the API installs and upgrades before it
 * listens, the worker waits for it, and nothing but the API is reachable.
 */

const DIR = join(import.meta.dirname, "../../deploy/dokploy");
const read = (name: string) => readFileSync(join(DIR, name), "utf8");

interface Service {
  image?: string;
  command?: string[];
  environment?: Record<string, string>;
  ports?: string[];
  networks?: string[];
  volumes?: string[];
  healthcheck?: { test?: string[] };
  deploy?: {
    labels?: string[];
    replicas?: number;
    restart_policy?: { condition?: string; max_attempts?: number };
  };
}
const stack = parse(read("stack.yml"), { merge: true }) as {
  services: Record<string, Service>;
  networks: Record<string, { external?: boolean } | null>;
};
const { services } = stack;
const example = read(".env.example");
/** Every name the example sets or offers in a comment: `NAME=` or `# NAME=`. */
const offered = new Set([...example.matchAll(/^#? ?([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1]!));

/** An image up to 1.0.0-rc.6 refuses an empty `QUARKINO_MODULES`: it is unset before anything runs. */
const NO_EMPTY_MODULES = '[ -n "$$QUARKINO_MODULES" ] || unset QUARKINO_MODULES; ';

describe("the Dokploy stack", () => {
  it("🔴 waits for Postgres before the first dump, so a cold start logs no failure (#190)", () => {
    const { out, err } = runBackupScript(services.backups!.command!, 3);
    expect(err).not.toContain("FAILED");
    expect(out.trim().split("\n")).toEqual([
      "waiting for Postgres",
      expect.stringMatching(/^backup written: /),
    ]);
    // Postgres that never answers is still said, rather than waited for in silence.
    expect(runBackupScript(services.backups!.command!, 1000).err).toContain("backup FAILED");
  });

  it("checks the worker by its heartbeat, since it serves no HTTP", () => {
    expect(services.worker!.healthcheck?.test).toEqual(["CMD", "node", "dist/worker/health.js"]);
  });

  it("publishes no port, and puts only the API on the network every project shares", () => {
    expect(Object.keys(services).sort()).toEqual([
      "api",
      "backups",
      "quarkino-postgres",
      "quarkino-redis",
      "worker",
    ]);
    for (const [name, service] of Object.entries(services)) {
      expect(service.ports, name).toBeUndefined();
      expect(service.networks, name).toEqual(
        name === "api" ? ["internal", "dokploy-network"] : ["internal"],
      );
    }
    expect(stack.networks["dokploy-network"]).toEqual({ external: true });
    // Swarm's own overlay: neither external, nor `internal: true`, which would
    // cut the worker off from the mail server.
    expect(stack.networks.internal).toBeNull();
  });

  it("names Postgres and Redis as no other project on the shared network does", () => {
    // Docker answers a name from every network the API is on: `redis` there is
    // also whoever else called theirs `redis`.
    const { DATABASE_URL, REDIS_URL } = services.api!.environment!;
    expect(new URL(REDIS_URL!.replace(/\$\{[^}]*\}/g, "x")).hostname).toBe("quarkino-redis");
    expect(DATABASE_URL).toContain("@quarkino-postgres:5432/");
    for (const generic of ["postgres", "redis", "db", "database", "cache"]) {
      expect(Object.keys(services)).not.toContain(generic);
    }
  });

  it("leaves every Traefik label to Dokploy", () => {
    // Dokploy labels the API in the `traefik.swarm.*` spelling. Traefik 3 skips
    // a service that also carries a `traefik.docker.*` one, and the domain 404s.
    expect(read("stack.yml").replace(/^\s*#.*$/gm, "")).not.toMatch(/traefik\./);
    expect(services.api!.deploy?.labels).toBeUndefined();
  });

  it("gives the API a deploy map no other service shares", () => {
    // Dokploy appends a domain's router labels to this map, in place: an anchor
    // shared with Postgres would put the domain on Postgres too.
    const text = read("stack.yml");
    const api = text.slice(text.indexOf("\n  api:\n"), text.indexOf("\n  worker:\n"));
    expect(api).not.toMatch(/^ {4}deploy: \*/m);
    for (const name of ["quarkino-postgres", "quarkino-redis", "worker"]) {
      expect(services[name]!.deploy?.labels, name).toBeUndefined();
    }
  });

  it("installs, then upgrades, then serves, and stops at the first that fails", () => {
    const script = services.api!.command!.at(-1)!;
    expect(services.api!.command!.slice(0, 2)).toEqual(["/bin/sh", "-c"]);
    expect(script.startsWith(NO_EMPTY_MODULES)).toBe(true);
    expect(script.slice(NO_EMPTY_MODULES.length).split(" && ")).toEqual([
      "node dist/cli.js install ${QUARKINO_INSTALL_ARGS:-}",
      "node dist/cli.js upgrade --backup-confirmed",
      "exec node dist/server.js",
    ]);
  });

  it("keeps the worker back until doctor finds the instance installed and current", () => {
    const script = services.worker!.command!.at(-1)!;
    expect(script.startsWith(NO_EMPTY_MODULES)).toBe(true);
    expect(script.slice(NO_EMPTY_MODULES.length)).toMatch(
      /^until node dist\/cli\.js doctor; do .*sleep 5; done; exec node dist\/worker\.js$/,
    );
  });

  it("🔴 hands QUARKINO_MODULES to the API and the worker, and an unset one as unset (#364)", () => {
    for (const name of ["api", "worker"]) {
      const service = services[name]!;
      expect(service.environment!.QUARKINO_MODULES, name).toBe("${QUARKINO_MODULES:-}");
      // What a process of the container then sees: the prelude, run by a shell.
      const prelude = service.command!.at(-1)!.slice(0, NO_EMPTY_MODULES.length);
      const seen = (value: string) =>
        execFileSync(
          "/bin/sh",
          ["-c", `${prelude.replaceAll("$$", "$")}echo "\${QUARKINO_MODULES-unset}"`],
          { env: { QUARKINO_MODULES: value }, encoding: "utf8" },
        ).trim();
      expect(seen(""), name).toBe("unset");
      expect(seen("content,helpdesk"), name).toBe("content,helpdesk");
    }
  });

  it("writes a backup on a schedule with the database's own image, and none deletes another", () => {
    const { backups } = services;
    expect(backups!.image).toBe(services["quarkino-postgres"]!.image);
    expect(backups!.environment!.PGHOST).toBe("quarkino-postgres");
    expect(backups!.volumes).toEqual(["backups:/backups"]);
    expect(backups!.command!.at(-1)).not.toMatch(/\brm\b|-delete|dropdb/);
  });

  it("runs one replica of each, restarted on failure without a limit", () => {
    for (const [name, service] of Object.entries(services)) {
      expect(service.deploy?.replicas, name).toBe(1);
      expect(service.deploy?.restart_policy, name).toMatchObject({ condition: "on-failure" });
      // A cap would leave the API down after a slow Postgres start.
      expect(service.deploy?.restart_policy?.max_attempts, name).toBeUndefined();
    }
  });

  it("gives the API and the worker one image, one database and one media volume", () => {
    const { api, worker } = services;
    expect(api!.image).toBe("${QUARKINO_IMAGE}");
    expect(worker!.image).toBe(api!.image);
    expect(worker!.volumes).toEqual(api!.volumes);
    for (const key of ["DATABASE_URL", "REDIS_URL", "NODE_ENV", ...ENV_SECRET_KEYS]) {
      expect(worker!.environment![key], key).toBe(api!.environment![key]);
      expect(api!.environment![key], key).toBeTruthy();
    }
    expect(api!.environment!.NODE_ENV).toBe("production");
    // The bootstrap variables are the install's, and the install is the API's.
    expect(Object.keys(api!.environment!).filter((key) => !(key in worker!.environment!))).toEqual([
      "ADMIN_EMAIL",
      "ADMIN_PASSWORD",
    ]);
  });

  it("passes every variable the env schema requires", () => {
    const missing = envSchema.required.filter((key) => !(key in services.api!.environment!));
    expect(missing).toEqual([]);
  });

  it("passes the address of every front end a link is built for (rc.2: ADMIN_APP_URL)", () => {
    // A stack names each variable, unlike the Compose bundle's `env_file`, so one
    // the schema reads but the stack forgets is silently its default: the
    // password-reset link then lands on the API's host instead of the panel's.
    for (const key of ["PUBLIC_APP_URL", "PUBLIC_WEB_URL", "ADMIN_APP_URL"]) {
      expect(services.api!.environment!, key).toHaveProperty(key);
      expect(services.worker!.environment!, key).toHaveProperty(key);
    }
  });

  it("offers in .env.example every variable the stack reads, and no secret with a value", () => {
    const readByStack = new Set(
      [...read("stack.yml").matchAll(/\$\{([A-Z][A-Z0-9_]*)/g)].map((m) => m[1]!),
    );
    expect([...readByStack].filter((name) => !offered.has(name)).sort()).toEqual([]);
    for (const key of [...ENV_SECRET_KEYS, "POSTGRES_PASSWORD", "ADMIN_EMAIL"]) {
      expect(example, key).toMatch(new RegExp(`^${key}=$`, "m"));
    }
    expect(example).not.toMatch(/^CORS_ORIGIN=\*/m);
  });
});
