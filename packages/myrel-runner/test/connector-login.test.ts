import { chmod, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cancelConnectorLogin, checkConnectorLogin, findUserCode, finishConnectorLogin, signInNotes, startConnectorLogin } from "../src/connector-login";

let home: string;
const savedPath = process.env.PATH;
const savedHome = process.env.FAKE_CLI_HOME;

async function fakeCli(name: string, body: string) {
  const file = join(home, "bin", name);
  await writeFile(
    file,
    `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const state = (f) => path.join(process.env.FAKE_CLI_HOME, f);
const args = process.argv.slice(2);
${body}
`,
  );
  await chmod(file, 0o755);
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "myrel-connector-login-"));
  await mkdir(join(home, "bin"), { recursive: true });
  process.env.FAKE_CLI_HOME = home;
  process.env.PATH = `${join(home, "bin")}:/usr/bin:/bin`;
  // Like firebase: login prints a link and exits; `fb login <code>` finishes; `fb status` says.
  await fakeCli(
    "fb",
    `if (args[0] === "status") process.exit(fs.existsSync(state("fb")) ? 0 : 1);
if (args[0] === "login" && args[1] && args[1] !== "--no-localhost") {
  if (args[1] !== "4/good-code") process.exit(1);
  fs.writeFileSync(state("fb"), "yes");
  process.exit(0);
}
if (fs.existsSync(state("fb"))) { console.log("Already logged in"); process.exit(0); }
console.log("1. Take note of your session ID:\\n\\n   2963A\\n\\n2. Visit the URL below:\\n\\n   https://auth.example.com/login?session=2963a639&x=1\\n\\n3. Complete the login by running:\\n   fb login <authorizationCode>");`,
  );
  // Like gcloud: prints a link, then reads the code on its input.
  await fakeCli(
    "gc",
    `if (args[0] === "status") process.exit(fs.existsSync(state("gc")) ? 0 : 1);
process.stdout.write("Go to the following link in your browser:\\n\\n    https://accounts.example.com/o/oauth2/auth?");
setTimeout(() => process.stdout.write("client_id=1&state=abc\\n\\nEnter authorization code: "), 20);
process.stdin.once("data", (chunk) => {
  if (String(chunk).trim() !== "good") process.exit(1);
  fs.writeFileSync(state("gc"), "yes");
  process.exit(0);
});
process.stdin.resume();`,
  );
});

afterEach(() => {
  process.env.PATH = savedPath;
  if (savedHome === undefined) delete process.env.FAKE_CLI_HOME;
  else process.env.FAKE_CLI_HOME = savedHome;
});

const firebaseLike = { login: "fb login --no-localhost", finish: "fb login {code}", status: "fb status" };
const gcloudLike = { login: "gc auth login", status: "gc status" };

describe("a command connector's sign-in on the computer", () => {
  it("shows a two-step sign-in's link and session ID, then finishes it with the code as an argument", async () => {
    const started = await startConnectorLogin(firebaseLike);
    if (!("pending" in started)) throw new Error("expected a waiting sign-in");
    expect(started.pending).toMatchObject({ url: "https://auth.example.com/login?session=2963a639&x=1", userCode: "2963A", needsCode: true });
    expect(await checkConnectorLogin(firebaseLike)).toBe(false);
    expect(await finishConnectorLogin(started.pending, "4/good-code")).toBe(true);
    expect(existsSync(join(home, "fb"))).toBe(true);
  });

  it("reports a wrong code as a failed sign-in", async () => {
    const started = await startConnectorLogin(firebaseLike);
    if (!("pending" in started)) throw new Error("expected a waiting sign-in");
    await expect(finishConnectorLogin(started.pending, "4/wrong")).rejects.toThrow(/did not finish/);
  });

  it("hands the code to a command that waits for it on its input, with a link split across writes", async () => {
    const started = await startConnectorLogin(gcloudLike);
    if (!("pending" in started)) throw new Error("expected a waiting sign-in");
    expect(started.pending.url).toBe("https://accounts.example.com/o/oauth2/auth?client_id=1&state=abc");
    expect(started.pending.needsCode).toBe(true);
    expect(await finishConnectorLogin(started.pending, "good")).toBe(true);
  });

  it("answers signed in when the CLI was signed in already and shows no link", async () => {
    await writeFile(join(home, "fb"), "yes");
    expect(await startConnectorLogin(firebaseLike)).toEqual({ signedIn: true });
  });

  it("refuses a link-only command without a finish command, and a missing CLI", async () => {
    await expect(startConnectorLogin({ login: "fb login --no-localhost" })).rejects.toThrow(/finish command/);
    await expect(startConnectorLogin({ login: "nope login" })).rejects.toThrow(/`nope` was not found/);
  });

  it("stops a cancelled sign-in's command", async () => {
    const started = await startConnectorLogin(gcloudLike);
    if (!("pending" in started)) throw new Error("expected a waiting sign-in");
    cancelConnectorLogin(started.pending);
    expect(await started.pending.done).not.toBe(0);
    await expect(finishConnectorLogin(started.pending, "good")).rejects.toThrow(/ended/);
  });

  it("knows nothing without a status command", async () => {
    expect(await checkConnectorLogin({ login: "fb login" })).toBeNull();
  });

  it("finds a device code but not one inside a link", () => {
    expect(findUserCode("Visit https://x.example/device?user_code=AAAA-BBBB and enter WXYZ-1234")).toBe("WXYZ-1234");
    expect(findUserCode("Visit https://x.example/device?user_code=AAAA-BBBB")).toBeUndefined();
  });

  it("notes a turn's commands whose CLI is not signed in, and trusts a signed-in answer for a while", async () => {
    const turn = [
      { transport: "stdio", name: "firebase", title: "Firebase", signInStatus: "fb status" },
      { transport: "stdio", name: "plain" },
      { transport: "http", name: "linear" },
    ];
    expect(await signInNotes(turn)).toEqual([expect.stringMatching(/^Firebase: its CLI is not signed in on this computer/)]);
    await writeFile(join(home, "fb"), "yes");
    expect(await signInNotes(turn)).toEqual([]);
  });
});
