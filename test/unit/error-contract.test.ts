import { afterEach, describe, expect, it } from "vitest";
import { ALL_ERROR_CODES, ERROR_CODES } from "../../src/i18n/error-codes.js";
import {
  DEFAULT_LOCALE,
  registerCatalog,
  resolveErrorMessage,
} from "../../src/i18n/error-catalog.js";
import * as errors from "../../src/utils/app-error.js";
import { composeFirstParty } from "../helpers/composition.js";

// The messages are the units' (M76 D76.4): this file resolves them with no app.
await composeFirstParty();

describe("error-code registry", () => {
  it("exposes every code exactly once", () => {
    const values = Object.values(ERROR_CODES);
    expect(new Set(values).size).toBe(values.length);
    expect(ALL_ERROR_CODES).toEqual(values);
  });

  it("every AppError subclass draws its code from the registry", () => {
    const instances: errors.AppError[] = [
      new errors.TooManyOtpRequestsError(),
      new errors.InvalidOtpError(),
      new errors.OtpLockedError(),
      new errors.UnauthorizedError(),
      new errors.BadRequestError(),
      new errors.ForbiddenError(),
      new errors.StepUpRequiredError(),
      new errors.NotFoundError(),
      new errors.InsufficientStockError(),
      new errors.ConflictError(),
      new errors.GoneError(),
      new errors.UnsupportedMediaError(),
      new errors.MediaTooLargeError(),
      new errors.ValidationError({ email: "required" }),
    ];
    for (const instance of instances) {
      expect(ALL_ERROR_CODES).toContain(instance.code);
      expect(instance.statusCode).toBeGreaterThanOrEqual(400);
    }
  });
});

describe("AppError.details", () => {
  it("ValidationError carries its field map under details.fields and on .fields", () => {
    const err = new errors.ValidationError({ email: "must be a valid email" });
    expect(err.code).toBe(ERROR_CODES.VALIDATION_FAILED);
    expect(err.statusCode).toBe(422);
    expect(err.fields).toEqual({ email: "must be a valid email" });
    expect(err.details).toEqual({ fields: { email: "must be a valid email" } });
  });

  it("a plain AppError has no details", () => {
    expect(new errors.NotFoundError().details).toBeUndefined();
  });
});

describe("resolveErrorMessage (catalog seam)", () => {
  afterEach(() => {
    // Undo any locale registered during a test so others stay isolated.
    registerCatalog("fa", {});
  });

  it("returns the default-locale catalog message when present", () => {
    expect(resolveErrorMessage(ERROR_CODES.INTERNAL_SERVER_ERROR, DEFAULT_LOCALE, "fallback")).toBe(
      "Something went wrong.",
    );
  });

  it("falls back to the supplied string for an un-catalogued code", () => {
    expect(resolveErrorMessage(ERROR_CODES.NOT_FOUND, DEFAULT_LOCALE, "Case not found.")).toBe(
      "Case not found.",
    );
  });

  it("prefers the requested locale over the default locale", () => {
    registerCatalog("fa", { INTERNAL_SERVER_ERROR: "خطایی رخ داد." });
    expect(resolveErrorMessage(ERROR_CODES.INTERNAL_SERVER_ERROR, "fa", "fallback")).toBe(
      "خطایی رخ داد.",
    );
  });

  it("falls back to the default locale when the requested locale lacks the code", () => {
    expect(resolveErrorMessage(ERROR_CODES.INTERNAL_SERVER_ERROR, "de", "fallback")).toBe(
      "Something went wrong.",
    );
  });
});
