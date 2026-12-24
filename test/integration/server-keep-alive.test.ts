import { connect, type Socket } from "node:net";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * A proxy keeps its connections to the API open between requests, and the API
 * must not be the one that closes them (#192): a request sent down a
 * connection the API is just closing is answered 502 by the proxy, and the API
 * never sees it. Traefik lets such a connection rest for 90 seconds by default.
 */

const TRAEFIK_IDLE_MS = 90_000;

const { buildApp } = await import("../../src/app.js");

let app: FastifyInstance;
let port: number;
/** `/__held`: when the server has the request, and what lets it be answered. */
let heldArrived: Promise<void>;
let answerHeld: () => void;
const sockets: Socket[] = [];

beforeEach(async () => {
  app = await buildApp();
  const held = new Promise<void>((resolve) => (answerHeld = resolve));
  let arrived: () => void;
  heldArrived = new Promise<void>((resolve) => (arrived = resolve));
  app.get("/__held", { schema: { hide: true } }, async () => {
    arrived();
    await held;
    return { ok: true };
  });
  await app.listen({ port: 0, host: "127.0.0.1" });
  port = (app.server.address() as AddressInfo).port;
});
afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  await app.close();
});

/** A connection as a proxy holds one: with one request answered on it, or none yet. */
async function connection(request: boolean): Promise<{ answer: string; closed: Promise<void> }> {
  const { socket, closed } = await open();
  if (!request) return { answer: "", closed };
  return { answer: await ask(socket, "/health"), closed };
}

async function ask(socket: Socket, path: string): Promise<string> {
  socket.write(`GET ${path} HTTP/1.1\r\nHost: localhost\r\n\r\n`);
  return new Promise<string>((resolve) =>
    socket.once("data", (chunk) => resolve(chunk.toString())),
  );
}

async function open(): Promise<{ socket: Socket; closed: Promise<void> }> {
  // Until the server holds it: a client is connected before Node has accepted it.
  const accepted = new Promise<void>((resolve) => app.server.once("connection", () => resolve()));
  const socket = connect(port, "127.0.0.1");
  sockets.push(socket);
  const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
  socket.on("error", () => undefined);
  await accepted;
  return { socket, closed };
}

describe("the API's idle connections (#192)", () => {
  it("🔴 are kept longer than a proxy keeps them, used or not yet used", async () => {
    expect(app.server.keepAliveTimeout).toBeGreaterThan(TRAEFIK_IDLE_MS);
    // Node closes a connection that never sent a request by this one.
    expect(app.server.headersTimeout).toBeGreaterThan(app.server.keepAliveTimeout);
    // What a client is told, on the wire.
    const { answer } = await connection(true);
    expect(answer).toMatch(/^HTTP\/1\.1 200/);
    const told = Number(/keep-alive: timeout=(\d+)/i.exec(answer)?.[1]);
    expect(told * 1_000).toBeGreaterThan(TRAEFIK_IDLE_MS);
  });

  it("🔴 do not hold a shutdown", async () => {
    const used = await connection(true);
    const unused = await connection(false);
    const started = performance.now();
    await app.close();
    await Promise.all([used.closed, unused.closed]);
    // Well inside the ten seconds a process is given.
    expect(performance.now() - started).toBeLessThan(3_000);
  });

  it("🔴 nor does one whose request is answered while it closes", async () => {
    const { socket, closed } = await open();
    const answer = ask(socket, "/__held");
    await heldArrived;
    const started = performance.now();
    const closing = app.close();
    // After the server has closed the connections that were at rest.
    await new Promise((resolve) => setTimeout(resolve, 300));
    answerHeld();
    expect(await answer).toMatch(/^HTTP\/1\.1 200/);
    // At rest only now: without the sweep it waits out the whole keep-alive.
    await Promise.all([closing, closed]);
    expect(performance.now() - started).toBeLessThan(3_000);
  });
});
