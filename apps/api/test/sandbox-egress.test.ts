import { cloudHostAllowed, DEFAULT_CLOUD_HOSTS, parseCloudHosts } from "@myrel/protocol";
import type { TaskSpec } from "@myrel/runner-core";
import { describe, expect, it } from "vitest";
import { allowedHosts, parseCloudNetwork, storeCloudNetwork } from "../src/sandbox/egress";

describe("cloudHostAllowed", () => {
  it("matches a host exactly, or under a *. entry's domain", () => {
    const allowed = ["api.example.com", "*.example.org"];
    expect(cloudHostAllowed("api.example.com", allowed)).toBe(true);
    expect(cloudHostAllowed("API.Example.com.", allowed)).toBe(true);
    expect(cloudHostAllowed("a.b.example.org", allowed)).toBe(true);
    // A *. entry is for subdomains only, and a look-alike suffix is not one.
    expect(cloudHostAllowed("example.org", allowed)).toBe(false);
    expect(cloudHostAllowed("evilexample.org", allowed)).toBe(false);
    expect(cloudHostAllowed("example.com", allowed)).toBe(false);
    expect(cloudHostAllowed("api.example.com.evil.net", allowed)).toBe(false);
  });
});

describe("parseCloudHosts", () => {
  it("reads one host per line, lower case and once each", () => {
    expect(parseCloudHosts("Api.example.com\n\n*.example.org, api.example.com ")).toEqual({ hosts: ["api.example.com", "*.example.org"] });
  });

  it("names what is not a host", () => {
    expect(parseCloudHosts("https://example.com\nok.example.com\nexample.com:8080")).toEqual({ invalid: ["https://example.com", "example.com:8080"] });
  });
});

describe("the project's stored network", () => {
  it("round-trips, open as no value", () => {
    expect(storeCloudNetwork({ mode: "open" })).toBeNull();
    expect(parseCloudNetwork(null)).toEqual({ mode: "open" });
    const stored = storeCloudNetwork({ mode: "limited", hosts: ["a.example.com", "a.example.com"] });
    expect(parseCloudNetwork(stored)).toEqual({ mode: "limited", hosts: ["a.example.com"] });
  });

  it("keeps the sandbox closed when the value cannot be read", () => {
    expect(parseCloudNetwork("{not json")).toEqual({ mode: "limited", hosts: [] });
    expect(parseCloudNetwork(JSON.stringify({ hosts: ["https://x"] }))).toEqual({ mode: "limited", hosts: [] });
  });
});

describe("allowedHosts", () => {
  it("adds the task's own addresses to the defaults and the project's hosts", () => {
    const spec = {
      mcp: { url: "https://myrel.example.net/mcp", connectors: [] },
      model: { baseUrl: "https://myrel.example.net/mcp/model" },
      workspace: { remote: "https://files.example.net/repo.git" },
      threadUrl: "not a url",
    } as unknown as TaskSpec;
    const hosts = allowedHosts({ mode: "limited", hosts: ["*.example.org"] }, spec);
    expect(hosts).toEqual(expect.arrayContaining([...DEFAULT_CLOUD_HOSTS, "myrel.example.net", "files.example.net", "*.example.org"]));
    expect(new Set(hosts).size).toBe(hosts.length);
    expect(hosts).toHaveLength(DEFAULT_CLOUD_HOSTS.length + 3);
  });
});
