import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { createWsTransport } from "../../src/services/realtime/ws.js";

/**
 * A socket the client closed before the route handed it to the hub (#312).
 *
 * The inbox's old route awaits three reads between the upgrade and `hub.open`.
 * A client that closes in that gap has fired its `close` event already, and a
 * transport that only listened for the event afterwards never told the hub:
 * the connection and its seat were held for ever. On a slow runner that was a
 * sixth connection where the test counted five.
 */
describe("a WebSocket transport made for a socket that has already closed", () => {
  let server: WebSocketServer | null = null;
  afterEach(async () => {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = null;
  });

  it("tells its close listener at once, so the hub lets the connection and its seat go", async () => {
    server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    const accepted = once(server, "connection") as Promise<[WebSocket]>;
    const client = new WebSocket(`ws://127.0.0.1:${port}`);
    const [socket] = await accepted;
    if (client.readyState !== WebSocket.OPEN) await once(client, "open");

    // The client leaves, and the server's socket has closed, before any
    // transport exists for it: the route was still awaiting.
    client.close();
    await once(socket, "close");
    expect(socket.readyState).toBe(WebSocket.CLOSED);

    const transport = createWsTransport(socket as never);
    let told = 0;
    transport.onClose(() => {
      told += 1;
    });
    await new Promise((resolve) => setImmediate(resolve));

    expect(told).toBe(1);
  });
});
