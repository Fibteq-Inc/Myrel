import { afterEach, describe, expect, it, vi } from "vitest";
import { anthropicCost, modelCallAllowed, type Price, proxyModel, responsesRefusal, streamCostScanner } from "../src/llm";

afterEach(() => vi.unstubAllGlobals());

const enc = new TextEncoder();

function run(upstream: Response, body: object, kind: "openai" | "anthropic" = "openai", prices?: Record<string, Price>, url = "https://up.test/v1/chat/completions") {
  const seen: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    seen.push({ url, init });
    return upstream;
  });
  const costs: (number | null)[] = [];
  const waits: Promise<unknown>[] = [];
  const req = new Request("https://myrel.test/api/agent-mcp/t/model/chat/completions", {
    method: "POST",
    headers: { authorization: "Bearer turn-token", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const res = proxyModel(req, { url, apiKey: "real-key", kind, prices }, async (call) => void (call.costUsd !== 0 && costs.push(call.costUsd)), (p) => void waits.push(p));
  return { res, seen, costs, settle: () => Promise.all(waits) };
}

describe("modelCallAllowed", () => {
  it("lets through inference calls only", () => {
    expect(modelCallAllowed("openai", "POST", "chat/completions")).toBe(true);
    expect(modelCallAllowed("openai", "POST", "responses")).toBe(true);
    expect(modelCallAllowed("anthropic", "POST", "v1/messages")).toBe(true);
    expect(modelCallAllowed("anthropic", "POST", "responses")).toBe(false);
    expect(modelCallAllowed("openai", "GET", "chat/completions")).toBe(false);
    expect(modelCallAllowed("openai", "POST", "files")).toBe(false);
    expect(modelCallAllowed("openai", "DELETE", "files/file-1")).toBe(false);
    expect(modelCallAllowed("openai", "POST", "chat/completions/../../files")).toBe(false);
    expect(modelCallAllowed("anthropic", "POST", "v1/files")).toBe(false);
  });
});

describe("proxyModel", () => {
  it("refuses an Anthropic call for another model too", async () => {
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (u: string) => {
      seen.push(u);
      return Response.json({});
    });
    const req = new Request("https://myrel.test/api/agent-mcp/t/model/v1/messages", { method: "POST", body: JSON.stringify({ model: "claude-opus-x", messages: [] }) });
    const out = await proxyModel(req, { url: "https://up.test/v1/messages", apiKey: "k", kind: "anthropic", model: "claude-sonnet-x" }, async () => {}, () => {});
    expect(out.status).toBe(403);
    expect(seen).toEqual([]);
  });

  it("refuses an OpenAI-compatible call for another model without calling the provider", async () => {
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      seen.push(url);
      return Response.json({});
    });
    const req = new Request("https://myrel.test/api/agent-mcp/t/model/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "accounts/fireworks/models/very-expensive", messages: [] }),
    });
    const out = await proxyModel(req, { url: "https://up.test/v1/chat/completions", apiKey: "k", kind: "openai", model: "firerouter/opus" }, async () => {}, () => {});
    expect(out.status).toBe(403);
    expect(seen).toEqual([]);
  });

  it("swaps the turn's token for the real key and reads a JSON call's cost header", async () => {
    const upstream = Response.json({ usage: { prompt_tokens: 1 } }, { headers: { "x-litellm-response-cost": "0.002", "x-litellm-key-spend": "5" } });
    const { res, seen, costs, settle } = run(upstream, { model: "firerouter/opus", messages: [] });
    const out = await res;
    await settle();
    expect(seen[0]!.url).toBe("https://up.test/v1/chat/completions");
    expect(new Headers(seen[0]!.init.headers).get("authorization")).toBe("Bearer real-key");
    expect(out.headers.get("x-litellm-key-spend")).toBeNull();
    expect(await out.json()).toEqual({ usage: { prompt_tokens: 1 } });
    expect(costs).toEqual([0.002]);
  });

  // The route passes the key for providers that cache per replica (not Anthropic's own API).
  it("sends the turn's cache key as session affinity when it is given one", async () => {
    const seen: RequestInit[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      seen.push(init);
      return Response.json({});
    });
    const req = () => new Request("https://myrel.test/m", { method: "POST", body: "{}" });
    const target = { url: "https://up.test/v1/chat/completions", apiKey: "k", cacheKey: "thr_1" };
    await proxyModel(req(), { ...target, kind: "openai" }, async () => {}, () => {});
    await proxyModel(req(), { ...target, cacheKey: undefined, kind: "anthropic" }, async () => {}, () => {});
    expect(new Headers(seen[0]!.headers).get("x-session-affinity")).toBe("thr_1");
    expect(new Headers(seen[1]!.headers).get("x-session-affinity")).toBeNull();
  });

  it("passes a stream through as is, asks for its usage chunk and takes the cost from it", async () => {
    const sse = 'data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":15,"cost":0.00002725}}\n\ndata: [DONE]\n\n';
    const upstream = new Response(
      new ReadableStream({
        start(c) {
          // Split mid-line, as the network does.
          c.enqueue(enc.encode(sse.slice(0, 60)));
          c.enqueue(enc.encode(sse.slice(60)));
          c.close();
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );
    const { res, seen, costs, settle } = run(upstream, { model: "m", stream: true, messages: [] });
    const out = await res;
    expect(await out.text()).toBe(sse);
    await settle();
    expect(JSON.parse(seen[0]!.init.body as string).stream_options).toEqual({ include_usage: true });
    expect(costs).toEqual([0.00002725]);
  });

  it("gives Anthropic its key as x-api-key, leaves the body alone and prices the call itself", async () => {
    const prices = { "claude-sonnet-x": { input: 3, output: 15, cachedInput: 0.3 } };
    const upstream = Response.json(
      { model: "claude-sonnet-x", usage: { input_tokens: 1000, cache_read_input_tokens: 1000, output_tokens: 100 } },
      { headers: { "x-litellm-response-cost": "9" } },
    );
    const { res, seen, costs, settle } = run(upstream, { model: "claude", stream: false }, "anthropic", prices);
    await res;
    await settle();
    const headers = new Headers(seen[0]!.init.headers);
    expect(headers.get("x-api-key")).toBe("real-key");
    expect(headers.get("authorization")).toBeNull();
    expect(JSON.parse(seen[0]!.init.body as string)).toEqual({ model: "claude", stream: false });
    // 1,000 uncached at $3/M + 1,000 cached at $0.30/M + 100 output at $15/M; never the header's figure
    expect(costs).toEqual([0.0048]);
  });

  it("keeps a Messages call to Fireworks on the turn's replica, with the key as x-api-key", async () => {
    const seen: RequestInit[] = [];
    vi.stubGlobal("fetch", async (_u: string, init: RequestInit) => {
      seen.push(init);
      return Response.json({ model: "kimi-k3", usage: { input_tokens: 1, output_tokens: 1 } });
    });
    const req = new Request("https://myrel.test/api/agent-mcp/t/model/v1/messages", { method: "POST", body: JSON.stringify({ model: "auto", messages: [] }) });
    const target = { url: "https://api.fireworks.ai/inference/v1/messages", apiKey: "fw", kind: "anthropic" as const, model: "auto", cacheKey: "thr_1" };
    expect((await proxyModel(req, target, async () => {}, () => {})).status).toBe(200);
    const headers = new Headers(seen[0]!.headers);
    expect(headers.get("x-api-key")).toBe("fw");
    expect(headers.get("x-session-affinity")).toBe("thr_1");
  });

  it("prices an Anthropic stream from message_start and message_delta", async () => {
    const prices = { "claude-sonnet-x": { input: 3, output: 15 } };
    const sse =
      'event: message_start\ndata: {"type":"message_start","message":{"model":"claude-sonnet-x","usage":{"input_tokens":1000,"output_tokens":1}}}\n\n' +
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"text":"hi"}}\n\n' +
      'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":200}}\n\n';
    const upstream = new Response(sse, { headers: { "content-type": "text/event-stream" } });
    const { res, costs, settle } = run(upstream, { model: "claude", stream: true }, "anthropic", prices);
    await (await res).text();
    await settle();
    // 1,000 input at $3/M + 200 output at $15/M
    expect(costs).toEqual([0.006]);
  });

  it("counts an Anthropic call it cannot price, and not a token count", async () => {
    const { res, costs, settle } = run(Response.json({ model: "claude-unknown", usage: { input_tokens: 5, output_tokens: 5 } }), { model: "x" }, "anthropic", {});
    await res;
    const counted = run(Response.json({ input_tokens: 5 }), { model: "x" }, "anthropic", {});
    await counted.res;
    await Promise.all([settle(), counted.settle()]);
    expect(costs).toEqual([null]);
    expect(counted.costs).toEqual([]);
  });

  it("prices a JSON call by the model its response names when the provider sends no cost", async () => {
    const prices = { "glm-5p3-flash": { input: 0.15, output: 0.5, cachedInput: 0.03 } };
    const upstream = Response.json({ model: "glm-5p3-flash", usage: { prompt_tokens: 11_400, completion_tokens: 644 } });
    const { res, costs, settle } = run(upstream, { model: "auto", messages: [] }, "openai", prices);
    await res;
    await settle();
    // 11,400 input at $0.15/M + 644 output at $0.50/M
    expect(costs).toEqual([0.002032]);
  });

  it("prices a stream by the model its chunks name and its usage chunk", async () => {
    const prices = { "kimi-k3": { input: 3, output: 15, cachedInput: 0.3 } };
    const sse =
      'data: {"model":"kimi-k3","choices":[{"delta":{"content":"hi"}}]}\n\n' +
      'data: {"model":"kimi-k3","choices":[],"usage":{"prompt_tokens":2000,"completion_tokens":100,"prompt_tokens_details":{"cached_tokens":1000}}}\n\ndata: [DONE]\n\n';
    const upstream = new Response(sse, { headers: { "content-type": "text/event-stream" } });
    const { res, costs, settle } = run(upstream, { model: "auto", stream: true, messages: [] }, "openai", prices);
    await (await res).text();
    await settle();
    // 1,000 uncached at $3/M + 1,000 cached at $0.30/M + 100 output at $15/M
    expect(costs).toEqual([0.0048]);
  });

  it("counts a call it cannot price as unpriced, and a call without usage not at all", async () => {
    const { res, costs, settle } = run(Response.json({ usage: { prompt_tokens: 1 } }), { model: "m", messages: [] });
    await res;
    const empty = run(Response.json({ choices: [] }), { model: "m", messages: [] });
    await empty.res;
    await Promise.all([settle(), empty.settle()]);
    expect(costs).toEqual([null]);
    expect(empty.costs).toEqual([]);
  });
});

describe("proxyModel with a call cut short", () => {
  /** A stream that sends `first` and then nothing more until it is dropped (or fails, with `fail`). */
  const hanging = (first: string, fail = false) =>
    new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(enc.encode(first));
          if (fail) c.error(new Error("connection reset"));
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );

  it("charges an Anthropic stream the harness drops for what message_start and the deltas so far said", async () => {
    const prices = { "claude-sonnet-x": { input: 3, output: 15 } };
    const sse =
      'event: message_start\ndata: {"type":"message_start","message":{"model":"claude-sonnet-x","usage":{"input_tokens":1000,"output_tokens":1}}}\n\n' +
      'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":200}}\n\n';
    const { res, costs, settle } = run(hanging(sse), { model: "claude", stream: true }, "anthropic", prices);
    const reader = (await res).body!.getReader();
    await reader.read();
    await reader.cancel();
    await settle();
    // 1,000 input at $3/M + 200 output at $15/M
    expect(costs).toEqual([0.006]);
  });

  it("charges an OpenAI-compatible stream cut off before its usage chunk for its prompt, or as unpriced", async () => {
    const prices = { "kimi-k3": { input: 3, output: 15 } };
    const body = { model: "auto", stream: true, messages: [{ role: "user", content: "x".repeat(3960) }] };
    const chunk = 'data: {"model":"kimi-k3","choices":[{"delta":{"content":"hi"}}]}\n\n';
    const dropped = run(hanging(chunk), body, "openai", prices);
    const reader = (await dropped.res).body!.getReader();
    await reader.read();
    await reader.cancel();
    await dropped.settle();
    // Its request, at about four characters a token, as input at $3/M.
    expect(dropped.costs).toEqual([(Math.ceil(JSON.stringify(body).length / 4) * 3) / 1_000_000]);

    // The provider breaking off counts the same; with no price, as an unpriced call.
    const broken = run(hanging('data: {"model":"unknown-model","choices":[]}\n\n', true), body, "openai", prices);
    await expect((await broken.res).text()).rejects.toThrow("connection reset");
    await broken.settle();
    expect(broken.costs).toEqual([null]);
  });

  it("charges nothing extra for a stream that ends without usage", async () => {
    const upstream = new Response('data: {"choices":[]}\n\ndata: [DONE]\n\n', { headers: { "content-type": "text/event-stream" } });
    const { res, costs, settle } = run(upstream, { model: "m", stream: true, messages: [] });
    await (await res).text();
    await settle();
    expect(costs).toEqual([]);
  });
});

describe("anthropicCost", () => {
  const prices = { "claude-sonnet-x": { input: 4, output: 20, cachedInput: 0.4 } };

  it("prices prompt cache writes above input: 1.25 times for 5 minutes, twice for an hour", () => {
    // 1,000 tokens written to the cache, no breakdown: the 5-minute rate, 1,000 * $4/M * 1.25.
    expect(anthropicCost({ input_tokens: 0, cache_creation_input_tokens: 1000, output_tokens: 0 }, "claude-sonnet-x", prices)).toBe(0.005);
    // 600 for 5 minutes, 400 for an hour: 600 * 5 + 400 * 8 micros.
    expect(
      anthropicCost(
        { input_tokens: 0, cache_creation_input_tokens: 1000, cache_creation: { ephemeral_5m_input_tokens: 600, ephemeral_1h_input_tokens: 400 }, output_tokens: 0 },
        "claude-sonnet-x",
        prices,
      ),
    ).toBe(0.0062);
    // With plain input, cache reads and output: 100 * 4 + 1,000 * 0.4 + 200 * 4 * 2 + 10 * 20 micros.
    expect(
      anthropicCost(
        { input_tokens: 100, cache_read_input_tokens: 1000, cache_creation_input_tokens: 200, cache_creation: { ephemeral_1h_input_tokens: 200 }, output_tokens: 10 },
        "claude-sonnet-x",
        prices,
      ),
    ).toBe(0.0026);
  });
});

describe("proxyModel's report", () => {
  it("times every call that used tokens, also one that costs nothing", async () => {
    vi.stubGlobal("fetch", async () => {
      await new Promise((r) => setTimeout(r, 30));
      return Response.json({ model: "free", usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0 } });
    });
    const calls: { ms: number; costUsd: number | null }[] = [];
    const waits: Promise<unknown>[] = [];
    const req = new Request("https://myrel.test/m", { method: "POST", body: JSON.stringify({ model: "free", messages: [] }) });
    await proxyModel(req, { url: "https://up.test/v1/chat/completions", apiKey: "k", kind: "openai" }, async (call) => void calls.push(call), (p) => void waits.push(p));
    await Promise.all(waits);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.costUsd).toBe(0);
    expect(calls[0]!.ms).toBeGreaterThanOrEqual(20);
  });
});

describe("proxyModel with the Responses API (Codex)", () => {
  const url = "https://up.test/v1/responses";
  const prices = { "gpt-x": { input: 3, output: 15, cachedInput: 0.3 } };

  it("leaves a stream's body alone and prices it from response.completed", async () => {
    const sse =
      'event: response.created\ndata: {"type":"response.created","response":{"model":"gpt-x","usage":null}}\n\n' +
      'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"hi"}\n\n' +
      'event: response.completed\ndata: {"type":"response.completed","response":{"model":"gpt-x","usage":{"input_tokens":2000,"input_tokens_details":{"cached_tokens":1000},"output_tokens":100}}}\n\n';
    const upstream = new Response(sse, { headers: { "content-type": "text/event-stream" } });
    const body = { model: "gpt-x", stream: true, input: [], store: false };
    const { res, seen, costs, settle } = run(upstream, body, "openai", prices, url);
    expect(await (await res).text()).toBe(sse);
    await settle();
    expect(seen[0]!.url).toBe(url);
    expect(JSON.parse(seen[0]!.init.body as string)).toEqual(body);
    // 1,000 uncached at $3/M + 1,000 cached at $0.30/M + 100 output at $15/M
    expect(costs).toEqual([0.0048]);
  });

  it("refuses, without calling the provider, what it could not hold to the turn or price", async () => {
    const codexTools = [
      { type: "function", name: "exec_command" },
      { type: "custom", name: "apply_patch" },
      { type: "namespace", name: "multi_agent_v1", tools: [{ type: "function", name: "spawn" }] },
    ];
    expect(responsesRefusal(JSON.stringify({ model: "gpt-x", input: [], store: false, tools: codexTools }))).toBeNull();
    for (const extra of [
      { background: true },
      { store: true },
      // The provider keeps the response unless told not to.
      { store: undefined },
      { store: null },
      { previous_response_id: "resp_1" },
      { conversation: "conv_1" },
      { tools: [...codexTools, { type: "web_search" }] },
      { tools: [{ type: "code_interpreter", container: { type: "auto" } }] },
      { tools: [{ type: "namespace", tools: [{ type: "file_search" }] }] },
      { tools: [{ type: "mcp", server_url: "https://x.test" }] },
    ]) {
      const { res, seen } = run(Response.json({}), { model: "gpt-x", input: [], store: false, ...extra }, "openai", prices, url);
      expect((await res).status, JSON.stringify(extra)).toBe(400);
      expect(seen).toEqual([]);
    }
  });

  it("prices a JSON response from its usage", async () => {
    const upstream = Response.json({ model: "gpt-x", usage: { input_tokens: 1000, output_tokens: 200 } });
    const { res, costs, settle } = run(upstream, { model: "gpt-x", input: [], store: false }, "openai", prices, url);
    await res;
    await settle();
    expect(costs).toEqual([0.006]);
  });
});

describe("streamCostScanner", () => {
  it("keeps the last usage cost and ignores other lines", () => {
    const s = streamCostScanner();
    s.push(enc.encode('data: {"usage":{"cost":0.1}}\ndata: not json "usage"\n'));
    s.push(enc.encode('data: {"usage":{"cost":0.3}}'));
    expect(s.cost()).toBe(0.3);
  });
});
