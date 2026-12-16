import { Socket } from "node:net";
import type { Readable } from "node:stream";

/**
 * The virus-scanner seam (M60 T60.6).
 *
 * Shaped on the storage abstraction next door and for the same reason: the
 * decision "which scanner" is a deployment decision, and a codebase that names
 * one in its business logic has made it once for everybody. There are two
 * implementations — `clamd`, and one that answers `SKIPPED` because no scanner
 * is configured.
 *
 * ## The no-op does NOT answer `CLEAN`
 *
 * It answers `SKIPPED`, and that is the single most important line in this
 * file. A no-op returning `CLEAN` would mean every instance with no scanner
 * asserts that a scanner examined its files — the record would be
 * indistinguishable from a real verdict, forever, and an instance turning
 * scanning on later could never tell which of its assets had actually been
 * looked at.
 */

export type ScanVerdict =
  | { status: "CLEAN" }
  | { status: "INFECTED"; detail: string }
  | { status: "SKIPPED" }
  | { status: "FAILED"; detail: string };

export interface MediaScanner {
  /** A stable name for logs and for the record of who answered. */
  readonly name: string;
  scan(body: Readable): Promise<ScanVerdict>;
}

/** The scanner an instance with none configured gets. */
export const noopScanner: MediaScanner = {
  name: "none",
  scan(body: Readable): Promise<ScanVerdict> {
    // The stream is consumed rather than left dangling: a `getObject` whose
    // body is never read holds a socket open until it times out, and the caller
    // has no way to know this implementation did not want it.
    body.resume();
    return Promise.resolve({ status: "SKIPPED" });
  },
};

export interface ClamdConfig {
  host: string;
  port: number;
  /** How long to wait for a verdict before giving up on this attempt. */
  timeoutMs: number;
}

const CHUNK_HEADER_BYTES = 4;

/**
 * `clamd`'s INSTREAM protocol, spoken directly.
 *
 * No client library, on the same reasoning as every other dependency decision
 * here: the protocol is a dozen lines — a command, length-prefixed chunks, a
 * zero-length terminator, one line back — and a library for it would be a
 * dependency to audit and update in exchange for nothing.
 *
 * ⚠️ **A refusal to answer is `FAILED`, never `CLEAN`.** A scanner that cannot
 * be reached is the case in which failing open turns the whole control off
 * exactly when it is malfunctioning, and it is the reason `FAILED` is not
 * servable.
 */
export function clamdScanner(config: ClamdConfig): MediaScanner {
  return {
    name: "clamd",
    scan(body: Readable): Promise<ScanVerdict> {
      return new Promise<ScanVerdict>((resolve) => {
        const socket = new Socket();
        let answer = "";
        let settled = false;

        const finish = (verdict: ScanVerdict): void => {
          if (settled) return;
          settled = true;
          socket.destroy();
          body.destroy();
          resolve(verdict);
        };

        socket.setTimeout(config.timeoutMs, () =>
          finish({ status: "FAILED", detail: "the scanner did not answer in time" }),
        );
        // The vendor's own error text is deliberately NOT propagated: it is
        // unbounded input from another process, and it ends up in a
        // notification. The CLASS of failure is what an operator can act on.
        socket.on("error", () =>
          finish({ status: "FAILED", detail: "the scanner is unreachable" }),
        );
        socket.on("data", (chunk) => {
          answer += chunk.toString("utf8");
        });
        socket.on("close", () => {
          if (settled) return;
          const line = answer.trim();
          if (line.endsWith("OK")) return finish({ status: "CLEAN" });
          if (line.endsWith("FOUND")) {
            // `stream: Eicar-Test-Signature FOUND` → the signature name.
            const found = /:\s*(.+?)\s+FOUND$/.exec(line)?.[1] ?? "unnamed signature";
            return finish({ status: "INFECTED", detail: found });
          }
          finish({ status: "FAILED", detail: "the scanner gave an answer we do not understand" });
        });

        socket.connect(config.port, config.host, () => {
          socket.write("zINSTREAM\0");
          body.on("data", (chunk: Buffer) => {
            const header = Buffer.alloc(CHUNK_HEADER_BYTES);
            header.writeUInt32BE(chunk.length, 0);
            socket.write(header);
            socket.write(chunk);
          });
          body.on("end", () => {
            const terminator = Buffer.alloc(CHUNK_HEADER_BYTES);
            terminator.writeUInt32BE(0, 0);
            socket.write(terminator);
          });
          body.on("error", () =>
            finish({ status: "FAILED", detail: "the object could not be read for scanning" }),
          );
        });
      });
    },
  };
}
