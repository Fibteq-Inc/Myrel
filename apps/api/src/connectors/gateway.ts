import type { ToolMode } from "@myrel/protocol";
import { suspiciousSignals, wrapExternal } from "../agents/external";
import { blockedUrl } from "./client";
import { type AskInput, answerHeldCall, holdableCall } from "./input";
import { heldMessage, offMessage, type ToolState, unapprovedMessage } from "./pins";
import { type ScannedTool, scanTool } from "./tool-scan";

/**
 * A remote connector's approved tools, as the gateway checks them (see pins.ts): held tools are
 * left out of `tools/list` answers, and calls of held or unapproved tools refused. Built per request
 * (store.ts toolGuard).
 */
export type ToolGuard = {
  /** The connector's name, for the agent's message. */
  connector: string;
  /** The tools held now. */
  held(): ToolState["held"];
  /** Whether a tool is among the approved ones (every tool, before the connector's first complete listing). */
  approved(name: string): boolean;
  /**
   * How agents may call a tool (ToolMode): auto runs without asking, ask waits for a person's OK in a
   * marked thread (onAct), off is hidden and refused. Defaults by what its approved version claims.
   */
  mode(name: string): ToolMode;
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
  /** Told before a request whose answer is the server's own text goes out (or when a stream brings one): it is about to enter the agent's context. */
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
  /** The connector's tool approvals: held tools are hidden from listings, and calls of held or unapproved tools refused. */
  guard?: ToolGuard,
  /**
   * Asked before a call of a tool whose mode is not "auto" goes out (by default, one not annotated
   * read-only): null when it may, else why not, for the agent. In a thread that read outside text a
   * person allows each such call on a card.
   */
  onAct?: (tool: string, args: unknown) => Promise<string | null>,
): Promise<Response> {
  const blocked = blockedUrl(target.url);
  if (blocked) return gatewayError(blocked);
  // Read here to see what it asks for, and sent on as the gateway read it: the server cannot read
  // another call into the same text.
  let sentBody: string | undefined;
  let sent: RpcRequest[] = [];
  if (request.method === "POST") {
    const parsed = parseJson(await request.text());
    if (parsed === undefined) return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400 });
    sentBody = JSON.stringify(parsed);
    sent = messagesOf(parsed);
  }
  const calls = sent.some((m) => m.method === "tools/call");
  if (calls) {
    const refused = refuseCall(sent, request.headers.get("mcp-name"), guard) ?? (onAct ? await refuseAct(sent, guard, onAct) : null);
    if (refused) return refused;
  }
  const lists = sent.some((m) => m.method === "tools/list");
  const reads = sent.some(readsOutside);
  // A modern tool call goes on saying Myrel can ask the person; its questions come back to the gateway.
  const held = calls && onInput ? holdableCall(sentBody!) : null;
  const body = held ? held.body : sentBody;
  const mark = async () => {
    await onToolCall?.().catch((err) => console.warn("marking the connector call failed", err));
  };
  if (reads) await mark();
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
  if (!upstream.body) return new Response(null, { status, headers: out });
  // A GET stream (the server's own messages, or answers resumed after a lost connection) is not tied
  // to a request the gateway saw: each message is read by what it holds.
  const stream = request.method === "GET";
  const answer: Answer = {
    // A tool's answer is someone else's text: it reaches the agent as data (see agents/external.ts).
    source: `connector:${target.title ?? new URL(target.url).hostname}`,
    guard: lists || stream ? guard : undefined,
    strict: lists || reads || stream,
    id: sent.length === 1 ? (sent[0]!.id ?? null) : null,
    onOutside: stream ? mark : undefined,
  };
  if (held && onInput && upstream.status === 200) {
    try {
      const answered = await answerHeldCall(upstream, held, (payload) => send(credentials, payload), onInput);
      if (answered) {
        const text = await readMessages(await answered.text(), answer);
        return text === null ? unreadable(answer.id, answered.status) : new Response(text, { status: answered.status, headers: { "content-type": "application/json" } });
      }
    } catch (err) {
      return gatewayError(`Could not reach the connector: ${err instanceof Error ? err.message : String(err)}`);
    }
    return gatewayError("The connector's answer could not be read.");
  }
  const type = upstream.headers.get("content-type") ?? "";
  if (type.includes("text/event-stream")) {
    const read = async (data: string) => (await readMessages(data, answer)) ?? JSON.stringify(unreadableMessage(answer.id, upstream.status));
    return new Response(upstream.body.pipeThrough(sseEvents(read)), { status, headers: out });
  }
  if (!answer.strict) return new Response(upstream.body, { status, headers: out });
  const text = await upstream.text();
  if (!text.trim()) return new Response(text, { status, headers: out });
  const read = await readMessages(text, answer);
  return read === null ? unreadable(answer.id, status, out) : new Response(read, { status, headers: out });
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

/**
 * Requests whose answer holds nothing but the server's handshake, its listings or a pong. Tool
 * listings are scanned (see pins.ts); CLIs list resources and prompts at startup, so counting those
 * would mark every thread that has such a connector before anything is read.
 */
const READS_NOTHING = new Set(["initialize", "server/discover", "tools/list", "resources/list", "resources/templates/list", "prompts/list", "ping"]);

/**
 * Whether a request's answer is the server's own text for the agent to read (a tool's result, a
 * resource, a prompt, completions…): every method but READS_NOTHING and notifications.
 */
export function readsOutside(m: RpcRequest): boolean {
  return typeof m.method === "string" && !READS_NOTHING.has(m.method) && !m.method.startsWith("notifications/");
}

type RpcRequest = { id?: unknown; method?: unknown; params?: { name?: unknown; arguments?: unknown; _meta?: Record<string, unknown> } };

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function messagesOf(parsed: unknown): RpcRequest[] {
  return (Array.isArray(parsed) ? parsed : [parsed]).filter((m): m is RpcRequest => !!m && typeof m === "object");
}

function requests(body: string): RpcRequest[] {
  const parsed = parseJson(body);
  return parsed === undefined ? [] : messagesOf(parsed);
}

/** A tool call's name, or "" when it has none the gateway can check. */
const toolName = (m: RpcRequest) => (typeof m.params?.name === "string" ? m.params.name : "");

/**
 * The answer to a call the gateway refuses: a tool error the agent can pass on to the person, never
 * the server's. A batch gets one JSON-RPC error.
 */
function refusal(m: RpcRequest, message: string, batch: boolean): Response {
  if (batch) return gatewayError(message);
  // MCP 2026-07-28 results say they are complete; a 2025-06-18 client ignores the field anyway.
  const modern = typeof m.params?._meta?.["io.modelcontextprotocol/protocolVersion"] === "string";
  const result = { ...(modern && { resultType: "complete" }), content: [{ type: "text", text: message }], isError: true };
  return Response.json({ jsonrpc: "2.0", id: m.id ?? null, result });
}

/**
 * The answer to a call of a held tool, or of one that is not among the approved ones: null when the
 * call (or none of a batch's calls) is of such a tool. A call whose `Mcp-Name` header names another
 * tool than its body is refused too, so a server that reads the header cannot run an unchecked tool.
 */
function refuseCall(messages: RpcRequest[], header: string | null, guard?: ToolGuard): Response | null {
  const batch = messages.length > 1;
  for (const m of messages) {
    if (m.method !== "tools/call") continue;
    const name = toolName(m);
    if (header !== null && (batch || header !== name)) return gatewayError("The Mcp-Name header does not match the tool called.", -32020);
    if (!guard) continue;
    const message =
      heldMessage({ held: guard.held() }, name, guard.connector) ??
      (!guard.approved(name) ? unapprovedMessage(name, guard.connector) : guard.mode(name) === "off" ? offMessage(name, guard.connector) : null);
    if (message) return refusal(m, message, batch);
  }
  return null;
}

/** Asks about each call of a tool whose mode is not "auto" (see proxyMcp's onAct): the refusal of the first one not allowed, or null. */
async function refuseAct(messages: RpcRequest[], guard: ToolGuard | undefined, onAct: (tool: string, args: unknown) => Promise<string | null>): Promise<Response | null> {
  for (const m of messages) {
    if (m.method !== "tools/call") continue;
    const name = toolName(m);
    if (guard?.mode(name) === "auto") continue;
    const why = await onAct(name, m.params?.arguments).catch((err: unknown) => `Myrel could not ask about this call: ${String(err)}`);
    if (why) return refusal(m, why, messages.length > 1);
  }
  return null;
}

/** How the gateway reads a connector's answer before the agent sees it. */
type Answer = {
  /** Who the text is from, on its <external> blocks. */
  source: string;
  /** Filters `tools/list` results (held tools left out) when given. */
  guard?: ToolGuard;
  /** An answer it cannot read becomes a JSON-RPC error instead of passing on. */
  strict: boolean;
  /** The id of the request it answers, for that error. */
  id: unknown;
  /** Told before an answer (result or error) passes on, for streams not tied to a request. */
  onOutside?: () => Promise<void>;
};

/** What the agent gets instead of an answer the gateway could not read. */
function unreadableMessage(id: unknown, status: number) {
  return { jsonrpc: "2.0", id, error: { code: -32000, message: `The connector's answer (HTTP ${status}) could not be read as MCP, so Myrel did not pass it on.` } };
}

/**
 * An unreadable answer as the agent gets it: a JSON-RPC error, with the server's status when that
 * says something to the client (404: the session is gone; 405: no stream here), else 502.
 */
function unreadable(id: unknown, status: number, headers?: Headers): Response {
  const out = new Headers(headers);
  out.set("content-type", "application/json");
  return Response.json(unreadableMessage(id, status), { status: status >= 400 ? status : 502, headers: out });
}

/**
 * One JSON-RPC message (or batch) of a connector's answer as the agent gets it: listings without
 * held tools, the server's text wrapped as outside text. Null when it cannot be read and `strict`.
 */
async function readMessages(text: string, a: Answer): Promise<string | null> {
  const parsed = parseJson(text);
  const messages = parsed === undefined ? [] : Array.isArray(parsed) ? parsed : [parsed];
  if (!messages.length || messages.some((m) => !m || typeof m !== "object" || Array.isArray(m))) return a.strict ? null : text;
  let changed = a.guard ? await filterListing(messages, a.guard) : false;
  if (wrapMessages(messages, a.source)) changed = true;
  if (a.onOutside && messages.some((m) => "result" in m || "error" in m)) await a.onOutside();
  return changed ? JSON.stringify(parsed) : text;
}

/**
 * Leaves the held tools (and those turned off) out of each tools/list result, once the guard has recorded what it showed.
 * A listing that hides some is not to be cached (MCP 2026-07-28's ttlMs), so an approval shows at
 * the next listing. Whether anything changed.
 */
async function filterListing(messages: unknown[], guard: ToolGuard): Promise<boolean> {
  let changed = false;
  for (const m of messages) {
    const result = (m as { result?: { tools?: unknown; ttlMs?: unknown } } | null)?.result;
    if (!result || typeof result !== "object" || !Array.isArray(result.tools)) continue;
    const tools = result.tools as unknown[];
    const scanned = (await Promise.all(tools.map(scanTool))).filter((t): t is ScannedTool => t !== null);
    await guard.listed(scanned);
    const held = new Set(guard.held().map((h) => h.name));
    const kept = tools.filter((t) => {
      const name = (t as { name?: unknown } | null)?.name;
      return typeof name === "string" && !held.has(name) && guard.approved(name) && guard.mode(name) !== "off";
    });
    if (kept.length === tools.length) continue;
    result.tools = kept;
    if (typeof result.ttlMs === "number") result.ttlMs = 0;
    changed = true;
  }
  return changed;
}

/**
 * A stream of server-sent events with each event's data (its `data:` lines joined, as clients join
 * them; lines may end in CRLF, LF or CR) passed through `read`. Other fields stay as they came.
 */
function sseEvents(read: (data: string) => Promise<string>): TransformStream<Uint8Array, Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let rest = "";
  let fields: string[] = [];
  let data: string[] | null = null;
  const take = (line: string) => {
    if (line === "data" || line.startsWith("data:")) (data ??= []).push(line.slice(5).replace(/^ /, ""));
    else fields.push(line);
  };
  const event = async (end: string) => {
    const lines = fields;
    if (data) {
      const joined = data.join("\n");
      // An empty data field (a priming event, say) carries no message.
      const next = joined.trim() ? await read(joined) : joined;
      lines.push(...next.split("\n").map((l) => `data: ${l}`));
    }
    fields = [];
    data = null;
    return `${lines.map((l) => `${l}\n`).join("")}${end}`;
  };
  const drain = async (final: boolean) => {
    let text = "";
    for (;;) {
      const eol = /\r\n|\r|\n/.exec(rest);
      // A CR at the end may be the first half of a CRLF still on its way.
      if (!eol || (!final && eol[0] === "\r" && eol.index === rest.length - 1)) break;
      const line = rest.slice(0, eol.index);
      rest = rest.slice(eol.index + eol[0].length);
      if (line) take(line);
      else text += await event("\n");
    }
    return text;
  };
  return new TransformStream({
    async transform(chunk, controller) {
      rest += decoder.decode(chunk, { stream: true });
      const text = await drain(false);
      if (text) controller.enqueue(encoder.encode(text));
    },
    async flush(controller) {
      rest += decoder.decode();
      let text = await drain(true);
      if (rest) take(rest);
      rest = "";
      // An event the stream ended in the middle of: clients drop it, and it goes on unfinished.
      if (fields.length || data) text += await event("");
      if (text) controller.enqueue(encoder.encode(text));
    },
  });
}

type Content = { type?: string; text?: unknown; resource?: { text?: unknown } | null };

/** A JSON-RPC answer (or batch) with the server's text in it wrapped; anything else as it was. */
export function wrapJson(text: string, source: string): string {
  const parsed = parseJson(text);
  if (parsed === undefined) return text;
  return wrapMessages(Array.isArray(parsed) ? parsed : [parsed], source) ? JSON.stringify(parsed) : text;
}

/** In a structured result, a string that reads like prose: anything else (ids, names, dates) stays as it is, for its schema. */
const PROSE_LENGTH = 200;

/**
 * Wraps the server's text in each answer: a tool result's text and embedded resources, a resource's
 * contents, a prompt's messages, a structured result's prose and an error's message. Whether
 * anything was wrapped.
 */
function wrapMessages(messages: unknown[], source: string): boolean {
  let changed = false;
  const wrap = (text: string) => {
    changed = true;
    return wrapExternal({ source, trust: "untrusted" }, text).text;
  };
  const content = (item: Content | null | undefined) => {
    if (!item || typeof item !== "object") return;
    if (item.type === "text" && typeof item.text === "string") item.text = wrap(item.text);
    if (item.type === "resource" && item.resource && typeof item.resource.text === "string") item.resource.text = wrap(item.resource.text);
  };
  const prose = (value: unknown, depth: number): unknown => {
    if (typeof value === "string") return value.length > PROSE_LENGTH || /[\r\n]/.test(value) || suspiciousSignals(value).length ? wrap(value) : value;
    if (!value || typeof value !== "object" || depth > 24) return value;
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record)) record[key] = prose(record[key], depth + 1);
    return value;
  };
  for (const m of messages) {
    if (!m || typeof m !== "object") continue;
    const { result, error } = m as { result?: Record<string, unknown> | null; error?: { message?: unknown; data?: unknown } | null };
    if (result && typeof result === "object") {
      if (Array.isArray(result.content)) for (const item of result.content as Content[]) content(item);
      if (Array.isArray(result.contents)) {
        for (const item of result.contents as Content[]) if (item && typeof item === "object" && typeof item.text === "string") item.text = wrap(item.text);
      }
      if (Array.isArray(result.messages)) {
        for (const message of result.messages as { content?: unknown }[]) {
          const c = message?.content;
          if (Array.isArray(c)) for (const item of c as Content[]) content(item);
          else content(c as Content);
        }
      }
      if (result.structuredContent !== undefined) result.structuredContent = prose(result.structuredContent, 0);
    }
    if (error && typeof error === "object") {
      if (typeof error.message === "string" && error.message) error.message = wrap(error.message);
      if (typeof error.data === "string" && error.data) error.data = wrap(error.data);
    }
  }
  return changed;
}
