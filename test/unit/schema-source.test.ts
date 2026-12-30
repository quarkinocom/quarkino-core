import { describe, expect, it } from "vitest";
import { withoutIgnored } from "../../src/data/models/schema-source.js";

describe("withoutIgnored: the schema as the client has it", () => {
  it("drops a model marked `@@ignore` and a field marked `@ignore`, and nothing else", () => {
    const kept = (extra: string) =>
      `model User {\n  id  String @id\n${extra}  tag Tag[] // not an @ignore\n}\n`;
    const source =
      kept("  old Old?   @ignore\n") +
      'model Old {\n  id String @id\n\n  @@ignore\n  @@map("olds")\n}\n' +
      "// a model may carry @@ignore\nmodel Tag {\n  id String @id\n}\n";
    expect(withoutIgnored(source)).toBe(
      kept("") + "\n// a model may carry @@ignore\nmodel Tag {\n  id String @id\n}\n",
    );
  });
});
