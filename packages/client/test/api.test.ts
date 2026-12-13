import { describe, expect, it } from "vitest";
import { ApiClient } from "../src/api";
import { memoryTokenStore } from "../src/token-store";

describe("ApiClient", () => {
  it("sends extra headers, the bearer token and the chosen credentials mode", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const api = new ApiClient({
      baseUrl: "https://myrel.example.com/",
      tokens: memoryTokenStore("tok"),
      headers: { origin: "myrel://" },
      credentials: "omit",
      fetch: async (url, init) => {
        calls.push({ url: String(url), init: init ?? {} });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    });
    await api.request("/api/notifications/subscriptions", { method: "POST", body: { kind: "expo", token: "t" } });
    const [call] = calls;
    expect(call?.url).toBe("https://myrel.example.com/api/notifications/subscriptions");
    expect(call?.init.credentials).toBe("omit");
    expect(call?.init.headers).toMatchObject({ origin: "myrel://", authorization: "Bearer tok" });
    expect(JSON.parse(String(call?.init.body))).toEqual({ kind: "expo", token: "t" });
  });

  it("sends back the newest D1 bookmark it was given", async () => {
    const sent: (string | undefined)[] = [];
    const answers = ["00000001-00000002", "00000001-00000001", null];
    const api = new ApiClient({
      baseUrl: "",
      fetch: async (_url, init) => {
        sent.push((init?.headers as Record<string, string>)["x-d1-bookmark"]);
        const bookmark = answers.shift();
        return new Response("{}", { status: 200, headers: bookmark ? { "x-d1-bookmark": bookmark } : {} });
      },
    });
    for (let i = 0; i < 4; i++) await api.request("/api/projects");
    // An older bookmark answered late (the second) does not replace the newer one.
    expect(sent).toEqual([undefined, "00000001-00000002", "00000001-00000002", "00000001-00000002"]);
  });

  it("carries two-factor sign-in's cookies in headers when it has no cookies", async () => {
    const sent: { path: string; headers: Record<string, string> }[] = [];
    const answers: Record<string, Record<string, string>> = {
      "/api/auth/sign-in/email": { "set-myrel-two-factor": "challenge.sig" },
      "/api/auth/two-factor/verify-totp": { "set-auth-token": "session", "set-myrel-two-factor": "", "set-myrel-trust-device": "trust.sig" },
    };
    const trusted = memoryTokenStore();
    const api = new ApiClient({
      baseUrl: "https://myrel.example.com",
      tokens: memoryTokenStore(),
      trustedDevice: trusted,
      fetch: async (url, init) => {
        const path = new URL(String(url)).pathname;
        sent.push({ path, headers: init?.headers as Record<string, string> });
        const body = path === "/api/auth/sign-in/email" && !trusted.get() ? { twoFactorRedirect: true, twoFactorMethods: ["totp"] } : {};
        return new Response(JSON.stringify(body), { status: 200, headers: answers[path] ?? {} });
      },
    });

    expect(await api.signIn({ email: "a@example.com", password: "pw" })).toMatchObject({ twoFactorRedirect: true });
    await api.verifyTwoFactor({ code: " 123 456 ", trustDevice: true });
    expect(sent[0]?.headers).toMatchObject({ "x-myrel-cookieless": "1" });
    expect(sent[0]?.headers["x-myrel-trust-device"]).toBeUndefined();
    expect(sent[1]?.headers).toMatchObject({ "x-myrel-two-factor": "challenge.sig" });
    expect(await api.tokens?.get()).toBe("session");
    expect(trusted.get()).toBe("trust.sig");

    // The next sign-in on this device sends the remembered device, and no used-up challenge goes anywhere.
    await api.signIn({ email: "a@example.com", password: "pw" });
    expect(sent[2]?.headers).toMatchObject({ "x-myrel-trust-device": "trust.sig" });
    await api.request("/api/projects");
    expect(sent[3]?.headers["x-myrel-two-factor"]).toBeUndefined();
  });

  it("leaves two-factor sign-in to cookies on the same-origin web", async () => {
    const sent: Record<string, string>[] = [];
    const api = new ApiClient({
      baseUrl: "",
      trustedDevice: memoryTokenStore("trust.sig"),
      fetch: async (_url, init) => {
        sent.push(init?.headers as Record<string, string>);
        return new Response("{}", { status: 200 });
      },
    });
    await api.signIn({ email: "a@example.com", password: "pw" });
    expect(sent[0]?.["x-myrel-cookieless"]).toBeUndefined();
    expect(sent[0]?.["x-myrel-trust-device"]).toBeUndefined();
  });
});
