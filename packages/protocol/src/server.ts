import { z } from "zod";

/**
 * Version of the client/server API contract. Bump on breaking changes; apps
 * refuse servers with a different major so a stale desktop or mobile build
 * fails clearly instead of half-working against a newer self-hosted server.
 */
export const API_VERSION = 1;

/** Returned by `GET /api/info`, so an app can check an address before signing in. */
export const ServerInfo = z.object({
  app: z.literal("myrel"),
  apiVersion: z.number().int().positive(),
  /** Display name of this deployment, e.g. "Myrel Cloud" or a company's self-hosted instance. */
  name: z.string(),
  auth: z.object({
    emailPassword: z.boolean(),
    /** Whether new accounts can be created. Older servers do not send it and always allowed it. */
    signUp: z.boolean().default(true),
    /** Whether this server verifies email addresses: invitations, admin rights and the cloud sandbox wait for it. */
    emailVerification: z.boolean().default(false),
    /**
     * A Cloudflare Turnstile challenge sign-up asks for: its token goes in the x-captcha-response
     * header. Null when the server has none (older servers do not send it).
     */
    captcha: z.object({ provider: z.literal("turnstile"), siteKey: z.string() }).nullable().default(null),
    /** Whether a forgotten password can be reset from a link sent by email (the server sends email). */
    passwordReset: z.boolean().default(false),
    /** Whether people can turn on two-factor sign-in (authenticator app and recovery codes). Older servers cannot. */
    twoFactor: z.boolean().default(false),
    /** Whether people can sign in with a passkey (in a browser on this server's own address). */
    passkey: z.boolean().default(false),
  }),
  /** Whether this server sells plans (the hosted service); self-hosted servers have none. */
  billing: z.boolean().default(false),
  /** Documents a new account must accept; sign-up sends `acceptTerms: true` when this is set. */
  legal: z.object({ terms: z.string().url(), privacy: z.string().url(), version: z.string() }).nullable().default(null),
});
export type ServerInfo = z.infer<typeof ServerInfo>;

/** How long proving it is still the person (POST /api/account/step-up) counts for the session. */
export const STEP_UP_SEC = 5 * 60;

/**
 * Proving it is still the person before a step that lets the computer run code: the authenticator
 * app's code (or a recovery code, `recovery`) when two-step sign-in is on, else the password.
 */
export const StepUpInput = z.object({
  code: z.string().trim().min(1).max(40).optional(),
  recovery: z.boolean().optional(),
  password: z.string().min(1).max(200).optional(),
});
export type StepUpInput = z.infer<typeof StepUpInput>;

/** The 403 a step answers when the session has not proved itself recently; `method` is what to ask for. */
export type StepUpRequired = { error: "step_up_required"; method: "code" | "password" };
