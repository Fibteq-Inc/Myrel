import { describe, expect, it } from "vitest";
import { z } from "zod";
import { handleMcp, mcpStatus, tool } from "../src/llm";

const echo = tool({ name: "echo", description: "Echo text.", input: z.object({ text: z.string().min(1) }), run: ({ text }) => text });
const info = { name: "myrel", version: "1" };

describe("handleMcp", () => {
  it("lists tools with their JSON schema and calls them", async () => {
    const list = (await handleMcp([echo], info, { jsonrpc: "2.0", id: 1, method: "tools/list" })) as {
      result: { tools: { name: string; inputSchema: { properties: object } }[] };
    };
    expect(list.result.tools[0]).toMatchObject({ name: "echo", inputSchema: { properties: { text: { type: "string" } } } });
    expect(await handleMcp([echo], info, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "echo", arguments: { text: "hi" } } })).toEqual({
      jsonrpc: "2.0",
      id: 2,
      result: { content: [{ type: "text", text: "hi" }], isError: false },
    });
  });

  it("reports bad input as a tool error and unknown methods as JSON-RPC errors", async () => {
    const bad = (await handleMcp([echo], info, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "echo", arguments: {} } })) as {
      result: { isError: boolean };
    };
    expect(bad.result.isError).toBe(true);
    expect(await handleMcp([echo], info, { jsonrpc: "2.0", id: 4, method: "resources/list" })).toMatchObject({ error: { code: -32601 } });
    expect(await handleMcp([echo], info, { nope: true })).toMatchObject({ error: { code: -32600 } });
  });

  it("answers notifications with nothing and batches with an array", async () => {
    expect(await handleMcp([echo], info, { jsonrpc: "2.0", method: "notifications/initialized" })).toBeNull();
    const batch = await handleMcp([echo], info, [
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 5, method: "ping" },
    ]);
    expect(batch).toEqual([{ jsonrpc: "2.0", id: 5, result: {} }]);
  });

  it("builds tools that take queries only for a message that lists or calls them, once per batch", async () => {
    let built = 0;
    const tools = async () => (built++, [echo]);
    // Connecting stays quick: Claude Code starts without a server that answers initialize slowly.
    await handleMcp(tools, info, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    await handleMcp(tools, info, { jsonrpc: "2.0", id: 2, method: "ping" });
    await handleMcp(tools, info, { jsonrpc: "2.0", id: 3, method: "server/discover" });
    expect(built).toBe(0);
    const batch = await handleMcp(tools, info, [
      { jsonrpc: "2.0", id: 4, method: "tools/list" },
      { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "echo", arguments: { text: "hi" } } },
    ]);
    expect(built).toBe(1);
    expect(batch).toMatchObject([{ id: 4, result: { tools: [{ name: "echo" }] } }, { id: 5, result: { content: [{ text: "hi" }] } }]);
  });

  it("speaks MCP 2026-07-28 without a handshake, and names its versions for one it does not know", async () => {
    const meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} };
    const found = (await handleMcp([echo], { ...info, instructions: "Use reply." }, { jsonrpc: "2.0", id: 1, method: "server/discover", params: { _meta: meta } })) as {
      result: Record<string, unknown>;
    };
    expect(found.result).toMatchObject({
      resultType: "complete",
      supportedVersions: expect.arrayContaining(["2026-07-28", "2025-06-18"]),
      capabilities: { tools: {} },
      _meta: { "io.modelcontextprotocol/serverInfo": { name: "myrel" } },
      instructions: "Use reply.",
      ttlMs: 0,
      cacheScope: "private",
    });
    const list = await handleMcp([echo], info, { jsonrpc: "2.0", id: 2, method: "tools/list", params: { _meta: meta } });
    expect(list).toMatchObject({ result: { resultType: "complete", tools: [{ name: "echo" }], ttlMs: 0, cacheScope: "private" } });
    const call = await handleMcp([echo], info, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { _meta: meta, name: "echo", arguments: { text: "hi" } } });
    expect(call).toEqual({ jsonrpc: "2.0", id: 3, result: { resultType: "complete", content: [{ type: "text", text: "hi" }], isError: false } });
    expect(mcpStatus(call!)).toBe(200);

    const future = await handleMcp([echo], info, { jsonrpc: "2.0", id: 4, method: "tools/list", params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2099-01-01" } } });
    expect(future).toMatchObject({ error: { code: -32022, data: { requested: "2099-01-01", supported: expect.arrayContaining(["2026-07-28"]) } } });
    expect(mcpStatus(future!)).toBe(400);
  });
});
