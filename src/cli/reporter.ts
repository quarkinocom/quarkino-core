/**
 * Where the CLI's output goes (M74 T74.6). One place decides it, so a command
 * cannot put a password somewhere it should not be.
 *
 * - A line of the report goes to stdout, or to stderr under `--json`, whose
 *   stdout is one JSON document (`output.schema.json`) and nothing else.
 * - Warnings and errors go to stderr; errors are in the document too.
 * - A password generated for somebody is shown once: on stderr, framed, or
 *   under `--json` in the document's `credentials[]` and nowhere else.
 */

export interface CliStreams {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

export interface Credential {
  /** Whose: `owner`, `developer`, or the recipe that minted it. */
  account: string;
  email: string;
  password: string;
}

export const EXIT = { ok: 0, failed: 1, refused: 2, usage: 3 } as const;
export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

export class Reporter {
  private readonly credentials: Credential[] = [];
  private readonly errors: string[] = [];

  constructor(
    private readonly streams: CliStreams,
    readonly json: boolean,
  ) {}

  say(line: string): void {
    (this.json ? this.streams.stderr : this.streams.stdout)(`${line}\n`);
  }

  warn(line: string): void {
    this.streams.stderr(`${line}\n`);
  }

  error(line: string): void {
    this.errors.push(line);
    this.streams.stderr(`${line}\n`);
  }

  secret(credential: Credential): void {
    if (this.json) {
      this.credentials.push(credential);
      return;
    }
    const rule = "=".repeat(66);
    this.streams.stderr(
      [
        rule,
        `${credential.account}: ${credential.email}`,
        `password: ${credential.password}`,
        "Shown once and stored only as a hash. Save it now: it cannot be shown again.",
        rule,
        "",
      ].join("\n"),
    );
  }

  /** Under `--json`, the one document on stdout; nothing otherwise. */
  finish(command: string, exitCode: ExitCode, result?: unknown): void {
    if (!this.json) return;
    const document = {
      command,
      ok: exitCode === EXIT.ok,
      exitCode,
      ...(result === undefined ? {} : { result }),
      ...(this.credentials.length > 0 ? { credentials: this.credentials } : {}),
      ...(this.errors.length > 0 ? { errors: this.errors } : {}),
    };
    this.streams.stdout(`${JSON.stringify(document)}\n`);
  }
}
