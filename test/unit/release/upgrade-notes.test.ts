import { describe, expect, it } from "vitest";
import { isNotePath, parseNote, renderNotes } from "../../../scripts/release/upgrade-notes.js";

/**
 * An upgrade note's file, read and rendered (M74 T74.3): the rules
 * `release:hygiene` refuses a merge request by, and the section the release
 * notes carry.
 */

const PATH = "docs/upgrade-notes/widgets-code.md";
const file = (front: string, body = "Adds `widgets.code`.") => `---\n${front}\n---\n\n${body}\n`;

describe("isNotePath", () => {
  it("is every markdown file directly in docs/upgrade-notes but the README", () => {
    expect(isNotePath(PATH)).toBe(true);
    expect(isNotePath("docs/upgrade-notes/README.md")).toBe(false);
    expect(isNotePath("docs/upgrade-notes/drafts/x.md")).toBe(false);
    expect(isNotePath("docs/upgrade-notes/x.txt")).toBe(false);
    expect(isNotePath("docs/upgrade-notes-x/x.md")).toBe(false);
  });
});

describe("parseNote", () => {
  it("reads kind, action and the body", () => {
    expect(parseNote(PATH, file("kind: migration\naction: none"))).toEqual({
      note: {
        path: PATH,
        slug: "widgets-code",
        kind: "migration",
        action: "none",
        body: "Adds `widgets.code`.",
      },
      problems: [],
    });
  });

  it("refuses action: required with an empty body (AC3), and any note with none", () => {
    expect(parseNote(PATH, file("kind: env\naction: required", "")).problems).toEqual([
      `${PATH}: action is required and the body is empty: say what the operator must do`,
    ]);
    expect(parseNote(PATH, file("kind: env\naction: none", "  \n")).problems).toEqual([
      `${PATH}: the body is empty: say what changed, and why nothing needs doing`,
    ]);
  });

  it("refuses an unknown kind or action, a key it does not read, and a missing front matter", () => {
    expect(parseNote(PATH, file("kind: schema\naction: maybe")).problems).toEqual([
      `${PATH}: kind is "schema", not one of migration, env, module`,
      `${PATH}: action is "maybe", not one of required, none`,
    ]);
    expect(parseNote(PATH, file("kind: env\naction: none\nacton: required")).problems).toEqual([
      `${PATH}: the front matter has "acton"; only kind and action are read`,
    ]);
    expect(parseNote(PATH, "Adds `widgets.code`.\n").problems).toEqual([
      `${PATH}: no front matter (--- kind: …, action: … ---) at the top`,
    ]);
    expect(parseNote(PATH, file("kind: [env")).problems[0]).toMatch(/is not YAML/);
  });

  it("refuses a name that is not lower-case words joined by hyphens", () => {
    const path = "docs/upgrade-notes/Widgets_Code.md";
    expect(parseNote(path, file("kind: env\naction: none")).problems).toEqual([
      `${path}: the name is not lower-case words joined by single hyphens`,
    ]);
  });

  it("reads a file written with CRLF line endings", () => {
    const crlf = file("kind: module\naction: none").replace(/\n/g, "\r\n");
    expect(parseNote(PATH, crlf).note?.kind).toBe("module");
  });
});

describe("renderNotes", () => {
  const note = (slug: string, action: "required" | "none", body: string) => ({
    path: `docs/upgrade-notes/${slug}.md`,
    slug,
    kind: "migration" as const,
    action,
    body,
  });

  it("is nothing when there are no notes", () => {
    expect(renderNotes([])).toBe("");
  });

  it("groups by action, required first, sorted by name, each body inside its item", () => {
    expect(
      renderNotes([
        note("b-none", "none", "B."),
        note("z-required", "required", "Run it.\n\n```sh\nnpm run x\n```"),
        note("a-none", "none", "A."),
      ]),
    ).toBe(
      [
        "### Upgrade notes",
        "",
        "#### Action required",
        "",
        "- **`z-required`** (migration)",
        "",
        "  Run it.",
        "",
        "  ```sh",
        "  npm run x",
        "  ```",
        "",
        "#### No action needed",
        "",
        "- **`a-none`** (migration)",
        "",
        "  A.",
        "",
        "- **`b-none`** (migration)",
        "",
        "  B.",
        "",
      ].join("\n"),
    );
  });

  it("leaves out a group with no notes", () => {
    expect(renderNotes([note("a", "none", "A.")])).not.toContain("Action required");
  });
});
