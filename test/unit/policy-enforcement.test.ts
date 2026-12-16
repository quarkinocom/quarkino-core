import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  enforceFileCount,
  enforcePolicy,
  kindForMime,
  simulateUpload,
  streamCeilingFor,
  type UploadCandidate,
} from "../../src/services/media/policy-enforcement.js";
import { sniffMime } from "../../src/services/media/sniff.js";
import type { ResolvedUploadPolicy } from "../../src/services/media/upload-policy.js";
import { AppError } from "../../src/utils/app-error.js";

/**
 * The enforcement path, exercised with no request in scope (M36 T36.1c).
 *
 * Every test in this file constructs a policy and some bytes and calls the
 * enforcer directly. That is the AC added by D36.1: enforcement is a pure
 * function of the policy and the observed bytes, which is what keeps the
 * deferred presigned path an addition rather than a rewrite — a confirm step
 * re-reads an object out of storage and has no request body to hold.
 */

function policy(overrides: Partial<ResolvedUploadPolicy> = {}): ResolvedUploadPolicy {
  return {
    id: "upl_test",
    key: "test",
    minFiles: 0,
    maxFiles: 1,
    minBytes: 0,
    maxBytes: 1_000_000,
    kindMaxBytes: {},
    allowedMimeTypes: [],
    allowedExtensions: [],
    allowedKinds: [],
    isPrivate: false,
    // Null is the default target — what every policy carries until an operator
    // points one somewhere else (M60 T60.9).
    storageTarget: null,
    renditionSet: {},
    ...overrides,
  };
}

// --- real fixture bytes, not header edits (AC1's test note) -----------------

/** A minimal but genuine PNG: the signature plus an IHDR chunk. */
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from([0x00, 0x00, 0x00, 0x0d]),
  Buffer.from("IHDR"),
  Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]),
]);

/** A genuine PDF header followed by a script payload — the polyglot case. */
const PDF_WITH_SCRIPT = Buffer.concat([
  Buffer.from("%PDF-1.7\n"),
  Buffer.from("<script>alert(1)</script>\n"),
  Buffer.from("%%EOF\n"),
]);

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const DOCX = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(20)]);
/** No magic bytes at all — the case the sniffer must not pretend to know. */
const PLAIN_TEXT = Buffer.from("name,email\nada,ada@example.com\n");

function candidate(
  bytes: Buffer,
  declaredMime: string,
  originalName = "file.bin",
): UploadCandidate {
  return { bytes, declaredMime, originalName };
}

function refusalKey(fn: () => unknown): string | undefined {
  try {
    fn();
    return undefined;
  } catch (error) {
    return error instanceof AppError ? error.messageKey : `unexpected: ${String(error)}`;
  }
}

describe("upload policy enforcement (T36.1c)", () => {
  describe("AC1 — the bytes decide, not the declared type", () => {
    it("refuses a PNG renamed as a PDF", () => {
      expect(
        refusalKey(() => enforcePolicy(policy(), candidate(PNG, "application/pdf", "cv.pdf"))),
      ).toBe("upload.content_mismatch");
    });

    it("refuses a PDF claiming to be an image", () => {
      expect(
        refusalKey(() =>
          enforcePolicy(policy(), candidate(PDF_WITH_SCRIPT, "image/png", "photo.png")),
        ),
      ).toBe("upload.content_mismatch");
    });

    it("refuses bytes that are recognisably NOTHING but claim a type we know", () => {
      // The direction a sniff-only check misses, and the one the M22 check
      // this replaces got right: `not a pdf` matches no signature at all, so
      // comparing sniffed-to-declared would wave it through as a PDF. The
      // declared type has a signature, so the bytes must match it.
      expect(
        refusalKey(() =>
          enforcePolicy(policy(), candidate(Buffer.from("not a pdf"), "application/pdf", "x.pdf")),
        ),
      ).toBe("upload.content_mismatch");
    });

    it("still accepts an unrecognisable type carrying unrecognisable bytes", () => {
      // Text formats genuinely have no magic bytes. Refusing everything
      // unrecognised would refuse every CSV, and the allow-list is the gate.
      expect(
        enforcePolicy(
          policy({ allowedMimeTypes: ["text/csv"] }),
          candidate(PLAIN_TEXT, "text/csv", "list.csv"),
        ).mimeType,
      ).toBe("text/csv");
    });

    it("stores the sniffed type, not the declared one, when they agree in family", () => {
      const verdict = enforcePolicy(policy(), candidate(JPEG, "image/jpeg", "a.jpg"));
      expect(verdict.mimeType).toBe("image/jpeg");
      expect(verdict.kind).toBe("IMAGE");
    });

    it("accepts a PDF-with-payload as a PDF — it IS one, and RAW is served forced-attachment", () => {
      // The polyglot is not refused for containing a script: it is a genuine
      // PDF and is stored as RAW, which the proxy serves with an attachment
      // disposition. Refusing it here would be refusing every PDF with an
      // embedded object.
      const verdict = enforcePolicy(
        policy(),
        candidate(PDF_WITH_SCRIPT, "application/pdf", "doc.pdf"),
      );
      expect(verdict.kind).toBe("RAW");
    });

    it("lets a zip-family document through under its declared member type", () => {
      // A `.docx` and a `.zip` are byte-identical at the header, so the sniff
      // reports the family and the allow-list — which names the member — is
      // what decides. Treating this as a mismatch would refuse every Office file.
      const docx = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
      const verdict = enforcePolicy(
        policy({ allowedMimeTypes: [docx] }),
        candidate(DOCX, docx, "report.docx"),
      );
      expect(verdict.mimeType).toBe(docx);
    });

    it("does not pretend to recognise bytes it has no signature for", () => {
      expect(sniffMime(PLAIN_TEXT)).toBeNull();
      const verdict = enforcePolicy(
        policy({ allowedMimeTypes: ["text/csv"] }),
        candidate(PLAIN_TEXT, "text/csv", "list.csv"),
      );
      expect(verdict.mimeType).toBe("text/csv");
    });
  });

  describe("AC2 — the size ceiling is known before the body is", () => {
    it("reports the widest number the policy could allow, for the stream to abort at", () => {
      // The caller aborts the read here. A check that ran only after buffering
      // would be a memory-exhaustion vector rather than a validation.
      expect(streamCeilingFor(policy({ maxBytes: 100, kindMaxBytes: { VIDEO: 9_000 } }))).toBe(
        9_000,
      );
      expect(streamCeilingFor(policy({ maxBytes: 100 }))).toBe(100);
    });

    it("refuses a file past the ceiling", () => {
      // `_bytes`, because a four-byte ceiling is named in bytes (#1026). The
      // unit the sentence uses is chosen from the value, so the number is exact
      // at every size — this one used to render "0 MB".
      expect(
        refusalKey(() =>
          enforcePolicy(policy({ maxBytes: 4 }), candidate(JPEG, "image/jpeg", "a.jpg")),
        ),
      ).toBe("upload.too_large_bytes");
    });

    it("applies the per-kind cap, which is tighter than the policy's own", () => {
      const tight = policy({ maxBytes: 1_000_000, kindMaxBytes: { IMAGE: 4 } });
      expect(refusalKey(() => enforcePolicy(tight, candidate(JPEG, "image/jpeg", "a.jpg")))).toBe(
        "upload.too_large_bytes",
      );
      // …and leaves a kind it does not name to the policy's number.
      expect(
        enforcePolicy(tight, candidate(PDF_WITH_SCRIPT, "application/pdf", "d.pdf")).kind,
      ).toBe("RAW");
    });

    it("refuses a file under minBytes", () => {
      expect(
        refusalKey(() =>
          enforcePolicy(policy({ minBytes: 5_000 }), candidate(JPEG, "image/jpeg", "a.jpg")),
        ),
      ).toBe("upload.too_small");
    });
  });

  describe("AC3 — the count is checked against the declared bounds", () => {
    it("names the bound it refused against", () => {
      expect(refusalKey(() => enforceFileCount(policy({ minFiles: 2 }), 1))).toBe(
        "upload.too_few_files",
      );
      expect(refusalKey(() => enforceFileCount(policy({ maxFiles: 3 }), 4))).toBe(
        "upload.too_many_files",
      );
      expect(() => enforceFileCount(policy({ minFiles: 1, maxFiles: 3 }), 2)).not.toThrow();
    });
  });

  describe("AC4 — a constraint in the request is not overridden, it is never read", () => {
    it("takes nothing from the candidate but its bytes, its name and its claim", () => {
      // The shape itself is the assertion: there is nowhere for a client-supplied
      // limit to enter. A caller inventing one has to change this interface.
      const keys = Object.keys(
        candidate(JPEG, "image/jpeg", "a.jpg") as unknown as Record<string, unknown>,
      ).sort();
      expect(keys).toEqual(["bytes", "declaredMime", "originalName"]);
    });

    it("still refuses an oversize file when the caller claims a bigger limit", () => {
      const attacker = {
        ...candidate(JPEG, "image/jpeg", "a.jpg"),
        maxBytes: 999_999_999,
        policy: { maxBytes: 999_999_999 },
      } as UploadCandidate;
      expect(refusalKey(() => enforcePolicy(policy({ maxBytes: 4 }), attacker))).toBe(
        "upload.too_large_bytes",
      );
    });
  });

  describe("the allow-lists", () => {
    it("refuses a type outside the list and accepts one inside it", () => {
      const images = policy({ allowedMimeTypes: ["image/png"] });
      expect(refusalKey(() => enforcePolicy(images, candidate(JPEG, "image/jpeg", "a.jpg")))).toBe(
        "upload.type_not_allowed",
      );
      expect(enforcePolicy(images, candidate(PNG, "image/png", "a.png")).kind).toBe("IMAGE");
    });

    it("honours the `*` wildcard the setting it replaces supported", () => {
      expect(
        enforcePolicy(policy({ allowedMimeTypes: ["*"] }), candidate(JPEG, "image/jpeg", "a.jpg"))
          .mimeType,
      ).toBe("image/jpeg");
    });

    it("refuses an extension outside the list", () => {
      expect(
        refusalKey(() =>
          enforcePolicy(
            policy({ allowedExtensions: ["png"] }),
            candidate(JPEG, "image/jpeg", "a.jpg"),
          ),
        ),
      ).toBe("upload.extension_not_allowed");
    });

    it("refuses a kind outside the list", () => {
      expect(
        refusalKey(() =>
          enforcePolicy(policy({ allowedKinds: ["RAW"] }), candidate(JPEG, "image/jpeg", "a.jpg")),
        ),
      ).toBe("upload.kind_not_allowed");
    });

    it("maps a MIME to exactly one kind", () => {
      expect(kindForMime("image/svg+xml")).toBe("SVG");
      expect(kindForMime("image/png")).toBe("IMAGE");
      expect(kindForMime("video/mp4")).toBe("VIDEO");
      expect(kindForMime("application/pdf")).toBe("RAW");
    });
  });

  describe("AC7 — the verdict records which policy accepted the file", () => {
    it("returns the policy id and its private flag", () => {
      const verdict = enforcePolicy(
        policy({ id: "upl_passports", isPrivate: true }),
        candidate(PDF_WITH_SCRIPT, "application/pdf", "p.pdf"),
      );
      expect(verdict.policyId).toBe("upl_passports");
      expect(verdict.isPrivate).toBe(true);
    });
  });
});

/**
 * The simulation answers with the acceptance path, not with a copy of it
 * (M56 T56.3, #213).
 *
 * The parity table below IS the specification. A simulator that says yes where
 * the real upload says no has handed the operator a written promise the system
 * breaks — so every row is run through BOTH `enforcePolicy` (with real bytes)
 * and `simulateUpload` (with a description of the same file), and the two
 * verdicts are compared. A second implementation would drift on some row here
 * rather than being caught by review.
 */
describe("M56 T56.3 — simulating an upload", () => {
  /**
   * One file, described two ways: the bytes the enforcer needs and the
   * description the simulator gets. `declaredMime` matches the bytes, because a
   * row where it does not is the one case the two are DOCUMENTED to disagree
   * about — asserted separately below.
   */
  interface ParityCase {
    name: string;
    policy: ResolvedUploadPolicy;
    bytes: Buffer;
    declaredMime: string;
    originalName: string;
    /** The message key the real upload gives, or null when it accepts. */
    expected: string | null;
  }

  const PARITY: ParityCase[] = [
    {
      name: "accepts a file every rule allows",
      policy: policy({ allowedMimeTypes: ["image/png"], allowedExtensions: ["png"] }),
      bytes: PNG,
      declaredMime: "image/png",
      originalName: "photo.png",
      expected: null,
    },
    {
      name: "refuses a file under the floor",
      policy: policy({ minBytes: 10_000 }),
      bytes: PNG,
      declaredMime: "image/png",
      originalName: "photo.png",
      expected: "upload.too_small",
    },
    {
      name: "refuses a file over the outer ceiling",
      policy: policy({ maxBytes: 4 }),
      bytes: PNG,
      declaredMime: "image/png",
      originalName: "photo.png",
      expected: "upload.too_large_bytes",
    },
    {
      name: "refuses a type the allow-list does not name",
      policy: policy({ allowedMimeTypes: ["image/jpeg"] }),
      bytes: PNG,
      declaredMime: "image/png",
      originalName: "photo.png",
      expected: "upload.type_not_allowed",
    },
    {
      // The ONLY row that can tell the MIME check from the extension check.
      // Found by sabotage: moving the extension check ahead of the MIME check
      // left all 36 cases green, because the parity table compares the
      // simulation against the real path and BOTH read the same
      // `enforceDescriptor` — a reordering moves the two together and parity
      // is preserved by construction. What catches an ordering change is a
      // row whose own expected key discriminates, and no other row here
      // violates both lists at once.
      name: "answers with the MIME rule when the type AND the extension are both refused",
      policy: policy({ allowedMimeTypes: ["image/jpeg"], allowedExtensions: ["jpg"] }),
      bytes: PNG,
      declaredMime: "image/png",
      originalName: "photo.png",
      expected: "upload.type_not_allowed",
    },
    {
      name: "refuses an extension the allow-list does not name",
      policy: policy({ allowedExtensions: ["jpg"] }),
      bytes: PNG,
      declaredMime: "image/png",
      originalName: "photo.png",
      expected: "upload.extension_not_allowed",
    },
    {
      name: "refuses a kind the policy does not accept",
      policy: policy({ allowedKinds: ["VIDEO"] }),
      bytes: PNG,
      declaredMime: "image/png",
      originalName: "photo.png",
      expected: "upload.kind_not_allowed",
    },
    {
      name: "refuses a file over the PER-KIND ceiling, which the outer one allows",
      policy: policy({ maxBytes: 1_000_000, kindMaxBytes: { IMAGE: 4 } }),
      bytes: PNG,
      declaredMime: "image/png",
      originalName: "photo.png",
      expected: "upload.too_large_bytes",
    },
    {
      name: "accepts a document whose zip-family sniff falls back to the declared type",
      policy: policy({
        allowedMimeTypes: [
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        ],
      }),
      bytes: DOCX,
      declaredMime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      originalName: "contract.docx",
      expected: null,
    },
    {
      name: "refuses a PDF the policy does not accept",
      policy: policy({ allowedMimeTypes: ["image/png"] }),
      bytes: PDF_WITH_SCRIPT,
      declaredMime: "application/pdf",
      originalName: "brochure.pdf",
      expected: "upload.type_not_allowed",
    },
    {
      name: "accepts an unsniffable file the policy allows by declared type",
      policy: policy({ allowedMimeTypes: ["text/csv"] }),
      bytes: PLAIN_TEXT,
      declaredMime: "text/csv",
      originalName: "people.csv",
      // The sniffer finds no magic bytes and does not pretend to: the declared
      // type stands, the allow-list names it, and both paths accept.
      expected: null,
    },
  ];

  /** What the real upload says, as the simulation reports it. */
  function realVerdict(testCase: ParityCase): { accepted: boolean; messageKey: string | null } {
    try {
      enforcePolicy(
        testCase.policy,
        candidate(testCase.bytes, testCase.declaredMime, testCase.originalName),
      );
      return { accepted: true, messageKey: null };
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      return { accepted: false, messageKey: error.messageKey ?? null };
    }
  }

  it.each(PARITY)("agrees with the real upload: $name", (testCase) => {
    const real = realVerdict(testCase);
    const simulated = simulateUpload(testCase.policy, {
      declaredMime: testCase.declaredMime,
      originalName: testCase.originalName,
      sizeBytes: testCase.bytes.length,
    });

    // The row's own expectation first, so a table that quietly stopped
    // exercising a rule fails here rather than passing because both sides
    // agree on the wrong answer. Two implementations that agree can both be
    // wrong; a table that asserts only agreement cannot tell.
    expect(real.messageKey, `the real upload's verdict changed for "${testCase.name}"`).toBe(
      testCase.expected,
    );
    expect(
      [simulated.accepted, simulated.refusal?.messageKey ?? null],
      `the simulation disagrees with the real upload about "${testCase.name}"`,
    ).toEqual([real.accepted, real.messageKey]);
  });

  it("carries the same PARAMS the real refusal carries, not only the same key", () => {
    const p = policy({ minBytes: 10_000 });
    let realParams: Record<string, string | number> | undefined;
    try {
      enforcePolicy(p, candidate(PNG, "image/png", "photo.png"));
    } catch (error) {
      realParams = (error as AppError).messageParams;
    }

    const simulated = simulateUpload(p, {
      declaredMime: "image/png",
      originalName: "photo.png",
      sizeBytes: PNG.length,
    });

    // A key without its params renders "the file is too small" with a blank
    // where the number should be, which is a worse answer than the refusal.
    expect(simulated.refusal?.params).toEqual(realParams);
    expect(simulated.refusal?.params).toEqual({ bytes: 10_000 });
  });

  it("reports the refusal the upload would give FIRST, when several rules refuse", () => {
    // Over the ceiling, wrong type, wrong extension and wrong kind, all at once.
    // The real upload answers with the size, because that check runs first, and
    // an operator asking "why not" needs the answer they will actually get.
    const p = policy({
      maxBytes: 4,
      allowedMimeTypes: ["image/jpeg"],
      allowedExtensions: ["jpg"],
      allowedKinds: ["VIDEO"],
    });

    const simulated = simulateUpload(p, {
      declaredMime: "image/png",
      originalName: "photo.png",
      sizeBytes: PNG.length,
    });

    expect(simulated.refusal?.messageKey).toBe("upload.too_large_bytes");
    expect(realVerdict({ ...PARITY[0]!, policy: p, bytes: PNG }).messageKey).toBe(
      "upload.too_large_bytes",
    );
  });

  it("🔒 names the check it could not run, on every call", () => {
    const accepted = simulateUpload(policy(), {
      declaredMime: "image/png",
      originalName: "photo.png",
      sizeBytes: PNG.length,
    });
    const refused = simulateUpload(policy({ minBytes: 10_000 }), {
      declaredMime: "image/png",
      originalName: "photo.png",
      sizeBytes: PNG.length,
    });

    // On BOTH answers. An accepted simulation is where the omission matters,
    // and a caller must not have to know that the field is only meaningful
    // there.
    expect(accepted.checksNotEvaluated).toEqual(["upload.content_mismatch"]);
    expect(refused.checksNotEvaluated).toEqual(["upload.content_mismatch"]);
  });

  it("keeps every rule inside a function the simulation also calls (T56.3)", async () => {
    // The parity table only sees a rule it has a ROW for. A fourth check added
    // inline to `enforcePolicy` — beside the composition rather than inside
    // `enforceOuterSize` or `enforceDescriptor` — would be run by the upload,
    // not by the simulation, and no existing row would notice: the two would
    // quietly diverge while every case here stayed green.
    //
    // So the composition itself is asserted. `enforcePolicy` is allowed to
    // measure the size and call the three steps, and nothing else; a rule that
    // wants to be added has to go where the simulation can reach it.
    const source = await readFile(
      new URL("../../src/services/media/policy-enforcement.ts", import.meta.url),
      "utf8",
    );
    const start = source.indexOf("export function enforcePolicy(");
    expect(
      start,
      "enforcePolicy was renamed — this guard is now measuring nothing",
    ).toBeGreaterThan(0);
    const body = source.slice(source.indexOf("{", start), source.indexOf("\n}", start));

    expect(
      body.match(/\bthrow\b/g) ?? [],
      "enforcePolicy refuses a file directly. Move the rule into enforceOuterSize or " +
        "enforceDescriptor, or the simulation will not run it (M56 T56.3).",
    ).toEqual([]);
    expect(
      ["enforceOuterSize", "resolveStoredMime", "enforceDescriptor"].filter(
        (step) => !body.includes(step),
      ),
      "enforcePolicy no longer composes the three steps the simulation shares with it",
    ).toEqual([]);
  });

  it("🔒 accepts a file the real upload refuses on its BYTES — the documented gap", () => {
    const p = policy({ allowedMimeTypes: ["image/png"], allowedExtensions: ["png"] });
    // A PDF wearing a PNG's name and declared type. The simulation has no bytes
    // and answers on what it was told; the real upload sniffs and refuses.
    const lying = { declaredMime: "image/png", originalName: "photo.png", sizeBytes: 4_096 };

    expect(simulateUpload(p, lying).accepted).toBe(true);
    expect(() => enforcePolicy(p, candidate(PDF_WITH_SCRIPT, "image/png", "photo.png"))).toThrow();

    // And the gap is the one the response declares, rather than an unnamed
    // difference: `content_mismatch` is exactly what the real upload threw.
    expect(simulateUpload(p, lying).checksNotEvaluated).toContain("upload.content_mismatch");
  });
});
