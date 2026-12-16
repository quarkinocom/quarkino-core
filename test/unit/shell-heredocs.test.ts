import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { trackedFiles } from "../helpers/tracked-files.js";

/**
 * No backtick in the body of an UNQUOTED heredoc (#820, #837).
 *
 * `scripts/worktree/new.sh` wrote the worktree's `.env` through `<<EOF`, whose
 * delimiter is unquoted so that `${N}` and the URLs interpolate — which also
 * means bash command-substitutes a backticked word in the PROSE. A comment
 * saying `connection_limit` ran `connection_limit`, printed "command not found"
 * right after "writing .env", and dropped the word from the file. Two lanes in
 * one round spent their first minutes reading it as the pool bound failing.
 *
 * Fixed in b11d524c by rewording the comment; this is what keeps it fixed. It
 * is not cosmetic in general: any backticked word that happens to be a real
 * command RUNS.
 */

/** `<<EOF` or `<<-EOF` with a bare delimiter; `<<'EOF'` and `<<"EOF"` do not expand. */
const UNQUOTED_HEREDOC = /<<-?\s*([A-Za-z_][A-Za-z0-9_]*)\s*$/;

function backticksInUnquotedHeredocs(file: string, source: string): string[] {
  const lines = source.split("\n");
  const found: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const open = lines[index]!.match(UNQUOTED_HEREDOC);
    if (!open) continue;
    const delimiter = open[1]!;
    for (let body = index + 1; body < lines.length; body += 1) {
      if (lines[body]!.trim() === delimiter) {
        index = body;
        break;
      }
      if (lines[body]!.includes("`")) found.push(`${file}:${body + 1}  ${lines[body]!.trim()}`);
    }
  }
  return found;
}

describe("shell heredocs", () => {
  it("finds a backtick in an unquoted heredoc, and not in a quoted one", () => {
    const fixture = [
      "cat <<EOF",
      "# so `connection_limit` survives",
      "EOF",
      "cat <<'EOF'",
      "# `quoted` is literal here",
      "EOF",
    ].join("\n");
    expect(backticksInUnquotedHeredocs("fixture.sh", fixture)).toEqual([
      "fixture.sh:2  # so `connection_limit` survives",
    ]);
  });

  it("no tracked shell script puts a backtick in an unquoted heredoc", () => {
    const files = trackedFiles(["*.sh"]);
    // new.sh is the file this exists for; a glob that stopped finding it would
    // pass on nothing.
    expect(files).toContain("scripts/worktree/new.sh");
    const offenders = files.flatMap((file) =>
      backticksInUnquotedHeredocs(file, readFileSync(file, "utf8")),
    );
    expect(
      offenders,
      "a backtick inside an unquoted heredoc is command substitution, even in a comment. " +
        "Reword, or quote the delimiter if nothing in the body needs to expand:\n  " +
        offenders.join("\n  "),
    ).toEqual([]);
  });
});
