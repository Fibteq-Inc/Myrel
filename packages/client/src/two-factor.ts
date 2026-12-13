import { encode } from "uqr";
import { ApiError } from "./api";
import type { StepUpRequired } from "@myrel/protocol";

/**
 * A QR code as one SVG path in a `size`×`size` box (one unit per module, a quiet zone included), so
 * the web (<svg>) and the mobile app (react-native-svg) draw the same thing with their own colors.
 */
export function qrPath(text: string): { size: number; d: string } {
  const { data, size } = encode(text, { ecc: "M", border: 2 });
  let d = "";
  data.forEach((row, y) => {
    row.forEach((on, x) => {
      if (on) d += `M${x} ${y}h1v1h-1z`;
    });
  });
  return { size, d };
}

/** The secret of an `otpauth://` URI, in groups of four, for typing into an app by hand. */
export function totpSecret(uri: string): string {
  try {
    const secret = new URL(uri).searchParams.get("secret") ?? "";
    return secret.replace(/(.{4})(?=.)/g, "$1 ");
  } catch {
    return "";
  }
}

/** The recovery codes as a text file to keep. */
export function recoveryCodesFile(codes: string[], server: string, email: string): string {
  return [`Myrel recovery codes`, `${email} · ${server}`, "", ...codes, "", "Each code works once."].join("\n");
}

export type TwoFactorProblem = "wrongCode" | "wrongPassword" | "tooManyTries" | "locked" | "expired" | "notVerified" | "notFresh" | null;

/** What went wrong in a two-factor or passkey step, from the server's error code; null: something else. */
export function twoFactorProblem(err: unknown): TwoFactorProblem {
  if (!(err instanceof ApiError)) return null;
  const code = typeof err.body === "object" && err.body && "code" in err.body ? String(err.body.code) : "";
  switch (code) {
    case "INVALID_CODE":
    case "INVALID_BACKUP_CODE":
      return "wrongCode";
    case "INVALID_PASSWORD":
      return "wrongPassword";
    case "TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE":
      return "tooManyTries";
    case "ACCOUNT_TEMPORARILY_LOCKED":
      return "locked";
    case "INVALID_TWO_FACTOR_COOKIE":
      return "expired";
    case "EMAIL_NOT_VERIFIED":
      return "notVerified";
    case "SESSION_NOT_FRESH":
      return "notFresh";
    default:
      return err.status === 401 && code === "" ? "wrongCode" : null;
  }
}

/**
 * What to ask for when a step needs the person to prove it is still them (apps/api src/step-up.ts):
 * "code" with two-step sign-in, else "password". Null when the call failed for another reason.
 */
export function stepUpRequired(err: unknown): StepUpRequired["method"] | null {
  if (!(err instanceof ApiError) || err.status !== 403) return null;
  const body = err.body as Partial<StepUpRequired> | null;
  return body?.error === "step_up_required" && (body.method === "code" || body.method === "password") ? body.method : null;
}
