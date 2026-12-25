import { type Project, type ProjectSettings, formatCloudVars, parseCloudVars } from "@myrel/protocol";
import { env as testEnv } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { agentSystem } from "../src/agents/harness-agent";
import { projectCloudEnv } from "../src/sandbox/cloud-env";
import { signUp } from "./fake-agent";

const env = testEnv as unknown as Env;

function api(path: string, init: RequestInit & { token?: string } = {}) {
  const headers = new Headers(init.headers);
  if (init.token) headers.set("authorization", `Bearer ${init.token}`);
  if (init.body) headers.set("content-type", "application/json");
  return exports.default.fetch(new Request(`http://myrel.test${path}`, { ...init, headers }));
}

describe("variables typed as in an .env file", () => {
  it("reads names, values, quotes and comments, and writes them back", () => {
    const parsed = parseCloudVars("# staging\nexport API_URL=https://x.test/?a=b\n\nGREETING=\"hello world \"\nEMPTY=\nAPI_URL=https://y.test");
    expect(parsed).toEqual({
      vars: [
        { name: "API_URL", value: "https://y.test" },
        { name: "GREETING", value: "hello world " },
        { name: "EMPTY", value: "" },
      ],
    });
    if ("vars" in parsed) expect(parseCloudVars(formatCloudVars(parsed.vars))).toEqual(parsed);
  });

  it("names the lines that are not one, without repeating their values", () => {
    expect(parseCloudVars("OK=1\nPATH=/x\nMYREL_X=1\nGITHUB_TOKEN_1=x\n1A=placeholder\njust words")).toEqual({
      invalid: ["PATH", "MYREL_X", "GITHUB_TOKEN_1", "1A", "just words"],
    });
  });
});

describe("a project's cloud environment", () => {
  async function setup() {
    const token = await signUp();
    const { project } = (await (await api("/api/projects", { method: "POST", token, body: JSON.stringify({ name: "Cloud" }) })).json()) as { project: Project };
    const path = `/api/projects/${project.id}/settings`;
    const change = (cloudEnv: unknown, as = token) => api(path, { method: "PATCH", token: as, body: JSON.stringify({ cloudEnv }) });
    const read = async () => ((await (await api(path, { token })).json()) as { settings: ProjectSettings }).settings.cloudEnv;
    return { token, project, change, read };
  }

  it("keeps secret values encrypted and answers only their names", async () => {
    const { project, change, read } = await setup();
    expect(await projectCloudEnv(env, project.id)).toBeNull();
    const res = await change({ setup: "apt-get install -y ffmpeg\r\n", vars: [{ name: "API_URL", value: "https://x.test" }], setSecrets: [{ name: "TEST_KEY", value: "placeholder-value-1" }] });
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain("placeholder-value-1");
    expect(await read()).toEqual({ setup: "apt-get install -y ffmpeg", vars: [{ name: "API_URL", value: "https://x.test" }], secretNames: ["TEST_KEY"] });
    const row = await env.DB.prepare("SELECT cloud_env, cloud_secrets FROM projects WHERE id = ?").bind(project.id).first<{ cloud_env: string; cloud_secrets: string }>();
    expect(JSON.stringify(row)).not.toContain("placeholder-value-1");
    expect(await projectCloudEnv(env, project.id)).toEqual({ setup: "apt-get install -y ffmpeg", vars: { API_URL: "https://x.test" }, secrets: { TEST_KEY: "placeholder-value-1" } });

    // A part left out stays; a value is replaced or removed by name.
    await change({ setSecrets: [{ name: "TEST_KEY", value: "placeholder-value-2" }, { name: "OTHER", value: "placeholder-value-3" }] });
    expect((await projectCloudEnv(env, project.id))?.secrets).toEqual({ TEST_KEY: "placeholder-value-2", OTHER: "placeholder-value-3" });
    await change({ removeSecrets: ["OTHER"], setup: "" });
    expect(await read()).toEqual({ setup: "", vars: [{ name: "API_URL", value: "https://x.test" }], secretNames: ["TEST_KEY"] });
    await change({ removeSecrets: ["TEST_KEY"], vars: [] });
    expect(await projectCloudEnv(env, project.id)).toBeNull();
  });

  it("does not let a readable and a secret variable share a name, nor take Myrel's own", async () => {
    const { change, read } = await setup();
    await change({ vars: [{ name: "TOKEN", value: "a" }, { name: "B", value: "b" }] });
    // Made secret: it leaves the readable list.
    expect((await change({ setSecrets: [{ name: "TOKEN", value: "placeholder-value-4" }] })).status).toBe(200);
    expect(await read()).toEqual({ setup: "", vars: [{ name: "B", value: "b" }], secretNames: ["TOKEN"] });
    expect((await change({ vars: [{ name: "TOKEN", value: "a" }] })).status).toBe(400);
    for (const name of ["PATH", "GITHUB_TOKEN", "MYREL_MCP_TOKEN", "LD_PRELOAD", "BASH_ENV", "a b"]) {
      expect((await change({ vars: [{ name, value: "x" }] })).status).toBe(400);
      expect((await change({ setSecrets: [{ name, value: "x" }] })).status).toBe(400);
    }
    expect((await change({ vars: Array.from({ length: 20 }, (_, i) => ({ name: `V${i}`, value: "x".repeat(8000) })) })).status).toBe(400);
  });

  it("is for owners and admins to change", async () => {
    const { project, change } = await setup();
    const member = await signUp();
    expect((await change({ setup: "true" }, member)).status).toBe(404);
    const { user } = (await (await api("/api/auth/get-session", { token: member })).json()) as { user: { id: string } };
    await env.DB.prepare("INSERT INTO project_members (project_id, user_id, role, created_at) VALUES (?1, ?2, 'member', ?3)").bind(project.id, user.id, Date.now()).run();
    expect((await change({ setup: "true" }, member)).status).toBe(403);
  });

  it("tells the agent the names, never a value", () => {
    const place = { kind: "cloud", images: false, saveBranch: "b" } as const;
    expect(agentSystem(place)).not.toContain("setup script");
    const told = agentSystem({ ...place, env: { setup: true, vars: ["API_URL"], secrets: ["TEST_KEY"] } });
    expect(told).toContain("/tmp/myrel-setup.log");
    expect(told).toContain("API_URL");
    expect(told).toContain("hold the project's secrets: TEST_KEY");
  });
});
