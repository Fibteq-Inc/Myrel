import { describe, expect, it } from "vitest";
import { ApiError } from "../src/api";
import { qrPath, stepUpRequired, totpSecret, twoFactorProblem } from "../src/two-factor";

describe("two-factor helpers", () => {
  it("draws a QR code as one path in a square with a quiet zone", () => {
    const { size, d } = qrPath("otpauth://totp/Myrel:a%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=Myrel");
    expect(size).toBeGreaterThanOrEqual(25);
    expect(d).toMatch(/^M\d+ \d+h1v1h-1z/);
    // The quiet zone is empty: nothing starts on the first row.
    expect(d).not.toMatch(/M\d+ 0h/);
  });

  it("shows the secret in groups of four", () => {
    expect(totpSecret("otpauth://totp/Myrel:a?secret=JBSWY3DPEHPK3PXP")).toBe("JBSW Y3DP EHPK 3PXP");
    expect(totpSecret("not a uri")).toBe("");
  });

  it("names what went wrong from the server's code", () => {
    expect(twoFactorProblem(new ApiError(401, { code: "INVALID_CODE", message: "Invalid code" }))).toBe("wrongCode");
    expect(twoFactorProblem(new ApiError(429, { code: "ACCOUNT_TEMPORARILY_LOCKED" }))).toBe("locked");
    expect(twoFactorProblem(new ApiError(401, { code: "INVALID_TWO_FACTOR_COOKIE" }))).toBe("expired");
    expect(twoFactorProblem(new ApiError(403, { code: "SESSION_NOT_FRESH" }))).toBe("notFresh");
    expect(twoFactorProblem(new Error("network"))).toBeNull();
  });
});

describe("stepUpRequired", () => {
  it("reads what a step asks for and ignores other refusals", () => {
    expect(stepUpRequired(new ApiError(403, { error: "step_up_required", method: "code" }))).toBe("code");
    expect(stepUpRequired(new ApiError(403, { error: "step_up_required", method: "password" }))).toBe("password");
    expect(stepUpRequired(new ApiError(403, { error: "forbidden" }))).toBeNull();
    expect(stepUpRequired(new ApiError(401, { error: "step_up_required", method: "code" }))).toBeNull();
    expect(stepUpRequired(new Error("offline"))).toBeNull();
  });
});
