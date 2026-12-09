import { wrapExternal } from "../agents/external";
import { blockedUrl } from "./client";
import { type AskInput, answerHeldCall, holdableCall } from "./input";
import { heldMessage, type ToolState } from "./pins";
import { type ScannedTool, scanTool } from "./tool-scan";

/**
 * A remote connector's approved tools, as the gateway checks them (see pins.ts): held tools are
 * left out of `tools/list` answers and their calls refused. Built per request (store.ts toolGuard).
 */
export type ToolGuard = {
  /** The connector's name, for the agent's message. */
  connector: string;
  /** The tools held now. */
  held(): ToolState["held"];
  /** Told what a listing showed, before the agent sees it: records what is new or changed. */
  listed(tools: ScannedTool[]): Promise<void>;
};

/**
 * Request headers an MCP client sends that the server needs too: those of 2025-06-18 (session,
 * resumption) and those MCP 2026-07-28 requires on every request (`Mcp-Method`, `Mcp-Name` for a
 * tool call, `Mcp-Param-*` for arguments a tool marks with `x-mcp-header`), without which a modern
 * server refuses the call with 400 / -32020.
 */
const FORWARD_REQUEST = ["content-type", "accept", "mcp-session-id", "mcp-protocol-version", "last-event-id", "mcp-method", "mcp-name"];
const FORWARD_REQUEST_PREFIX = "mcp-param-";
/** Response headers the client needs back. */
const FORWARD_RESPONSE = ["content-type", "mcp-session-id", "mcp-protocol-version", "cache-control"];

/**
 * Passes one MCP request from the thread's agent to a remote connector, adding the connector's
 * credentials, and streams the answer back as it comes (JSON or SSE). The agent only ever holds
 * its turn token, never the connector's.
 */
export async function proxyMcp(
  request: Request,
  target: { url: string; headers: Record<string, string>; title?: string },
  fetcher: typeof fetch = fetch,
  /** Told before a tool call goes out: its answer is about to enter the agent's context. */
  onToolCall?: () => Promise<void>,
  /**
   * Told when the server answers 401 to the credentials sent (`again` once a retry was refused too):
   * new credentials to send the call once more with, or why the agent has to carry on without it.
   */
  onRefused?: (headers: Record<string, string>, again: boolean) => Promise<Refusal>,
  /**
   * Puts a connector's question (an MCP 2026-07-28 elicitation in an `input_required` result) to the
   * person and waits for the answer; with it, the gateway holds such calls and sends them again with
   * the answers (connectors/input.ts).
   */
  onInput?: AskInput,
  /** The connector's tool approvals: held tools are hidden from listings and their calls refused. */
  guard?: ToolGuard,
): Promise<Response> {
  const blocked = blockedUrl(target.url);
  if (blocked) return gatewayError(blocked);
  // Read here to see whether it calls a tool; sent on as the same text.
  const sentBody = request.method === "POST" ? await request.text() : undefined;
  const calls = sentBody !== undefined && callsTool(sentBody);
  if (calls && guard) {
    const refused = refuseHeld(sentBody!, guard);
    if (refused) return refused;
  }
  const lists = !!guard && sentBody !== undefined && listsTools(sentBody);
  // A modern tool call goes on saying Myrel can ask the person; its questions come back to the gateway.
  const held = calls && onInput ? holdableCall(sentBody!) : null;
  const body = held ? held.body : sentBody;
  if (calls && onToolCall) await onToolCall().catch((err) => console.warn("marking the connector call failed", err));
  const send = (credentials: Record<string, string>, payload = body) => {
    const headers = new Headers(credentials);
    for (const [name, value] of request.headers) {
      if (FORWARD_REQUEST.includes(name) || name.startsWith(FORWARD_REQUEST_PREFIX)) headers.set(name, value);
    }
    return fetcher(target.url, { method: request.method, headers, body: payload, redirect: "manual" });
  };
  let credentials = target.headers;
  let upstream: Response;
  try {
    upstream = await send(target.headers);
    // A 401 that does not challenge the token (no Bearer in WWW-Authenticate, which RFC 6750 and
    // MCP's authorization spec require when the token is at fault) is the server's own trouble:
    // Fibteq Flow's internal relay answers so for a late or replayed request. Renewing for it would
    // spend a refresh token for nothing, and servers that rotate them end the whole sign-in when one
    // answer is lost. The call goes once more as it was.
    if (upstream.status === 401 && onRefused && !challengesToken(upstream)) {
      await upstream.body?.cancel();
      upstream = await send(target.headers);
      if (upstream.status === 401 && !challengesToken(upstream)) {
        await upstream.body?.cancel();
        return gatewayError(
          `${target.title ?? "The connector"} refused this call (HTTP 401) without saying its sign-in is at fault. The sign-in is kept; try the call again in a little while.`,
        );
      }
    }
    // A refused token is Myrel's to renew (or to ask the person about), never the agent's CLI's: a
    // 401 passed on would have it start a sign-in of its own against Myrel's gateway.
    let sent = target.headers;
    for (const again of [false, true]) {
      if (upstream.status !== 401 || !onRefused) break;
      await upstream.body?.cancel();
      const next = await onRefused(sent, again).catch((err: unknown) => ({ error: `Could not renew the connector's sign-in: ${String(err)}` }));
      if ("error" in next) return gatewayError(next.error);
      sent = next.retry;
      upstream = await send(sent);
    }
    credentials = sent;
  } catch (err) {
    return gatewayError(`Could not reach the connector: ${err instanceof Error ? err.message : String(err)}`);
  }
  const out = new Headers();
  for (const name of FORWARD_RESPONSE) {
    const value = upstream.headers.get(name);
    if (value) out.set(name, value);
  }
  // A refusal of the stored credentials is the connector's to fix in Myrel, not the agent's to log in to.
  const status = upstream.status >= 300 && upstream.status < 400 ? 502 : upstream.status;
  if (lists && guard && upstream.body && upstream.status === 200) {
    const type = upstream.headers.get("content-type") ?? "";
    if (type.includes("text/event-stream")) return new Response(upstream.body.pipeThrough(filterEvents(guard)), { status, headers: out });
    if (type.includes("json")) return new Response(await filterListing(await upstream.text(), guard), { status, headers: out });
  }
  if (!calls || !upstream.body) return new Response(upstream.body, { status, headers: out });
  // A tool's answer is someone else's text: it reaches the agent as data (see agents/external.ts).
  const source = `connector:${target.title ?? new URL(target.url).hostname}`;
  if (held && onInput && upstream.status === 200) {
    try {
      const answered = await answerHeldCall(upstream, held, (payload) => send(credentials, payload), onInput);
      if (answered) {
        const text = await answered.text();
        return new Response(wrapJson(text, source), { status: answered.status, headers: { "content-type": "application/json" } });
      }
    } catch (err) {
      return gatewayError(`Could not reach the connector: ${err instanceof Error ? err.message : String(err)}`);
    }
    return gatewayError("The connector's answer could not be read.");
  }
  const type = upstream.headers.get("content-type") ?? "";
  if (type.includes("text/event-stream")) return new Response(upstream.body.pipeThrough(wrapEvents(source)), { status, headers: out });
  if (type.includes("json")) {
    const text = await upstream.text();
    return new Response(wrapJson(text, source), { status, headers: out });
  }
  return new Response(upstream.body, { status, headers: out });
}

/** Whether a 401 says the token is at fault: a Bearer challenge in WWW-Authenticate. */
export function challengesToken(res: Response): boolean {
  return /\bbearer\b/i.test(res.headers.get("www-authenticate") ?? "");
}

/** What the gateway does about a 401: send the call again with these credentials, or tell the agent why not. */
export type Refusal = { retry: Record<string, string> } | { error: string };

/**
 * A JSON-RPC error the agent can read, as a 502: a 401 would have its CLI start a sign-in of its
 * own, and a sign-in that ended is the person's to renew from a card in the thread.
 */
export function gatewayError(message: string, code = -32000): Response {
  return Response.json({ jsonrpc: "2.0", id: null, error: { code, message } }, { status: 502 });
}

/** What the agent is told when a connector's sign-in has ended and the person was asked to sign in again. */
export function signedOutMessage(title: string): string {
  return `The sign-in to ${title} has ended. Myrel put a card in the thread asking the person to sign in again; carry on without it until they do.`;
}

/** Whether a JSON-RPC message (or batch) calls a tool. */
export function callsTool(body: string): boolean {
  return requests(body).some((m) => m.method === "tools/call");
}

/** Whether a JSON-RPC message (or batch) lists tools. */
export function listsTools(body: string): boolean {
  return requests(body).some((m) => m.method === "tools/list");
}

type RpcRequest = { id?: unknown; method?: unknown; params?: { name?: unknown; _meta?: Record<string, unknown> } };

function requests(body: string): RpcRequest[] {
  try {
    const parsed: unknown = JSON.parse(body);
    return (Array.isArray(parsed) ? parsed : [parsed]).filter((m): m is RpcRequest => !!m && typeof m === "object");
  } catch {
    return [];
  }
}

/**
 * The answer to a call of a held tool: a tool error the agent can pass on to the person, never the
 * server's. Null when the call (or none of a batch's calls) is of a held tool.
 */
function refuseHeld(body: string, guard: ToolGuard): Response | null {
  const messages = requests(body);
  for (const m of messages) {
    if (m.method !== "tools/call" || typeof m.params?.name !== "string") continue;
    const message = heldMessage({ held: guard.held() }, m.params.name, guard.connector);
    if (!message) continue;
    if (messages.length > 1) return gatewayError(message);
    // MCP 2026-07-28 results say they are complete; a 2025-06-18 client ignores the field anyway.
    const modern = typeof m.params._meta?.["io.modelcontextprotocol/protocolVersion"] === "string";
    const result = { ...(modern && { resultType: "complete" }), content: [{ type: "text", text: message }], isError: true };
    return Response.json({ jsonrpc: "2.0", id: m.id ?? null, result });
  }
  return null;
}

/**
 * A tools/list answer (or batch) without the held tools, once the guard has recorded what it
 * showed. A listing that hides some is not to be cached (MCP 2026-07-28's ttlMs), so an approval
 * shows at the next listing.
 */
async function filterListing(text: string, guard: ToolGuard): Promise<string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return text;
  }
  let changed = false;
  for (const m of Array.isArray(parsed) ? parsed : [parsed]) {
    const result = (m as { result?: { tools?: unknown; ttlMs?: unknown } } | null)?.result;
    if (!result || !Array.isArray(result.tools)) continue;
    const tools = result.tools as unknown[];
    const scanned = (await Promise.all(tools.map(scanTool))).filter((t): t is ScannedTool => t !== null);
    await guard.listed(scanned);
    const held = new Set(guard.held().map((h) => h.name));
    const kept = tools.filter((t) => !held.has((t as { name?: unknown } | null)?.name as string));
    if (kept.length === tools.length) continue;
    result.tools = kept;
    if (typeof result.ttlMs === "number") result.ttlMs = 0;
    changed = true;
  }
  return changed ? JSON.stringify(parsed) : text;
}

/** The same for a stream of server-sent events: each `data:` line holds one JSON-RPC message. */
function filterEvents(guard: ToolGuard): TransformStream<Uint8Array, Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let rest = "";
  const line = async (l: string) => (l.startsWith("data:") ? `data: ${await filterListing(l.slice(5).trimStart(), guard)}` : l);
  return new TransformStream({
    async transform(chunk, controller) {
      rest += decoder.decode(chunk, { stream: true });
      const lines = rest.split("\n");
      rest = lines.pop() ?? "";
      const out: string[] = [];
      for (const l of lines) out.push(await line(l));
      if (out.length) controller.enqueue(encoder.encode(`${out.join("\n")}\n`));
    },
    async flush(controller) {
      rest += decoder.decode();
      if (rest) controller.enqueue(encoder.encode(await line(rest)));
    },
  });
}

type Content = { type?: string; text?: unknown };

/** A JSON-RPC answer (or batch) with each tool result's text wrapped; anything else as it was. */
export function wrapJson(text: string, source: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return text;
  }
  const messages = Array.isArray(parsed) ? parsed : [parsed];
  let changed = false;
  for (const m of messages) {
    const content = (m as { result?: { content?: unknown } } | null)?.result?.content;
    if (!Array.isArray(content)) continue;
    for (const item of content as Content[]) {
      if (item?.type !== "text" || typeof item.text !== "string") continue;
      item.text = wrapExternal({ source, trust: "untrusted" }, item.text).text;
      changed = true;
    }
  }
  return changed ? JSON.stringify(parsed) : text;
}

/** The same for a stream of server-sent events: each `data:` line holds one JSON-RPC message. */
function wrapEvents(source: string): TransformStream<Uint8Array, Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let rest = "";
  const line = (l: string) => (l.startsWith("data:") ? `data: ${wrapJson(l.slice(5).trimStart(), source)}` : l);
  return new TransformStream({
    transform(chunk, controller) {
      rest += decoder.decode(chunk, { stream: true });
      const lines = rest.split("\n");
      rest = lines.pop() ?? "";
      if (lines.length) controller.enqueue(encoder.encode(`${lines.map(line).join("\n")}\n`));
    },
    flush(controller) {
      rest += decoder.decode();
      if (rest) controller.enqueue(encoder.encode(line(rest)));
    },
  });
}
