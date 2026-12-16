import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  NULLABLE_RULE,
  nodesWith,
  OPENAPI_VERSION,
  validatorFindings as findings,
} from "../../../scripts/endpoint-inventory/document-rules.js";
import { REPO_ROOT } from "./org-scope-predicates.js";

/**
 * The committed OpenAPI document is valid for the version it declares (#1131).
 *
 * 🔴 It was not. It declared `3.0.3` while its schemas used 3.1's JSON Schema
 * idioms, and 4 296 schema errors followed. Three of four client generators
 * refused it (#13). The validator also found two defects that were not version
 * noise:
 *
 * - `GET /checkout/return/{providerKey}` published `type` and
 *   `additionalProperties` as query parameters. Its querystring schema had no
 *   `properties`, so the generator read the schema's own keywords as the list.
 * - `GET /media/{assetId}` declared a `variant` path parameter that is not in
 *   its path template.
 *
 * This is the document every client is generated from, so its validity is a
 * contract rule rather than a nicety. `gen:inventory:check` keeps the committed
 * file equal to what the app serves, which is why checking the file is enough.
 *
 * `@readme/openapi-parser` validates against the version's official schema AND
 * the rules a schema cannot state: a path parameter missing from its template,
 * a duplicated parameter, a duplicated `operationId`.
 *
 * The rules are `scripts/endpoint-inventory/document-rules.ts`, shared with a
 * project's own document (`npm run project:openapi -- --check`, M82 T82.3):
 * one copy, so a project is held to the rules the core is held to today.
 */

type Document = {
  openapi: string;
  paths: Record<string, Record<string, { parameters?: Parameter[] }>>;
};
type Parameter = { in: string; name: string; required?: boolean; schema?: unknown };

function committed(): Document {
  return JSON.parse(
    readFileSync(join(REPO_ROOT, "docs/endpoints/openapi.json"), "utf8"),
  ) as Document;
}

describe("the OpenAPI document (#1131)", () => {
  it("declares 3.1.0, the version its schemas are written in", () => {
    expect(committed().openapi).toBe(OPENAPI_VERSION);
  });

  it("validates with zero errors", async () => {
    expect(await findings(committed())).toEqual([]);
  });

  it("carries no `nullable`, a 3.0 keyword a 3.1 reader ignores", () => {
    // Not an error to the validator: 3.1 admits unknown keywords. That is the
    // danger. A generator reading 3.1 skips it and types the field as never
    // null. The 3.1 spelling is `type: ["string", "null"]`.
    expect(nodesWith(committed().paths, "nullable"), NULLABLE_RULE).toEqual([]);
  });

  it("publishes the payment return's gateway parameters as none, not as its schema keywords", () => {
    const names = (committed().paths["/checkout/return/{providerKey}"]?.get?.parameters ?? [])
      .filter((parameter) => parameter.in === "query")
      .map((parameter) => parameter.name);
    expect(names).toEqual([]);
  });

  it("gives each media route the path parameters its template has", () => {
    const pathNames = (path: string) =>
      (committed().paths[path]?.get?.parameters ?? [])
        .filter((parameter) => parameter.in === "path")
        .map((parameter) => parameter.name)
        .sort();
    expect(pathNames("/media/{assetId}")).toEqual(["assetId"]);
    expect(pathNames("/media/{assetId}/{variant}")).toEqual(["assetId", "variant"]);
  });

  // The validator is what the rule rests on, so each defect it was adopted to
  // catch is planted here and must be refused. A validator that stopped
  // checking would otherwise pass this file for the wrong reason.
  //
  // Planted into the two real routes the defects were found on, cut out of the
  // committed document with its components. Not into the whole document: under
  // a 3.0 header it yields over four thousand errors, and formatting them takes
  // about ninety seconds.
  describe("the validator refuses each defect it was adopted for", () => {
    const excerpt = (): Document => {
      const whole = committed() as Document & Record<string, unknown>;
      const paths = [
        "/checkout/return/{providerKey}",
        "/media/{assetId}",
        "/media/{assetId}/{variant}",
      ];
      return {
        ...whole,
        paths: Object.fromEntries(paths.map((path) => [path, whole.paths[path]!])),
      };
    };

    it("accepts the excerpt as it stands, so a refusal below is the plant's", async () => {
      expect(await findings(excerpt())).toEqual([]);
    });

    const planted: [string, (document: Document) => void][] = [
      [
        "a schema keyword published as a query parameter",
        (document) => {
          document.paths["/checkout/return/{providerKey}"]!.get!.parameters!.push({
            in: "query",
            name: "type",
            schema: "object",
          });
        },
      ],
      [
        "a path parameter absent from its template",
        (document) => {
          document.paths["/media/{assetId}"]!.get!.parameters!.push({
            in: "path",
            name: "variant",
            required: true,
            schema: { type: "string" },
          });
        },
      ],
      [
        "a 3.0 header over 3.1 schemas",
        (document) => {
          document.openapi = "3.0.3";
        },
      ],
    ];

    it.each(planted)("%s", async (_name, plant) => {
      const document = excerpt();
      plant(document);
      expect(await findings(document)).not.toEqual([]);
    });
  });
});
