import type { ConnectorTool } from "@myrel/protocol";
import { type ScannedTool, scanTool } from "./tool-scan";

/**
 * Just enough of an MCP client to check a remote server and list its tools, over Streamable HTTP (a
 * JSON or an SSE answer) with the connector's headers. It speaks MCP 2026-07-28 first (no handshake:
 * `server/discover`, then requests that carry their version) and falls back to the 2025-06-18
 * handshake (`initialize`) for a server that does not know it, as the spec's version negotiation
 * says. The agent's own calls do not come through here; they pass through the gateway (gateway.ts).
 */

/** The handshake-free MCP version, and the one before it this client falls back to. */
export const MODERN_VERSION = "2026-07-28";
const LEGACY_VERSION = "2025-06-18";
const TIMEOUT_MS = 15_000;
const CLIENT_INFO = { name: "myrel", version: "1" };

/**
 * A listed tool as the connector's row keeps it; readOnly, destructive: the fingerprint of a version
 * annotated read-only, or as one that may delete or overwrite.
 */
export type ListedTool = Pick<ConnectorTool, "name" | "description"> & { readOnly?: string; destructive?: string };

/**
 * scanned: every listed tool's fingerprint and signals (tool-scan.ts); complete: false when the
 * listing had more pages than the probe reads, so the tools it did not see are not forgotten.
 */
export type ProbeResult =
  | { ok: true; tools: ListedTool[]; scanned: ScannedTool[]; complete: boolean; version: string }
  | { ok: false; error: string };

/** A JSON-RPC error a server answered, with the HTTP status it came with. */
class RpcFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: number | undefined,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

export async function probeConnector(url: string, headers: Record<string, string>, fetcher: typeof fetch = fetch): Promise<ProbeResult> {
  const blocked = blockedUrl(url);
  if (blocked) return { ok: false, error: blocked };
  try {
    let id = 0;
    let session: string | null = null;
    const post = async (version: string, modern: boolean, method: string, params?: Record<string, unknown>, notify = false) => {
      const rpcId = notify ? null : ++id;
      const body = modern ? { ...params, _meta: modernMeta(version) } : params;
      const res = await fetcher(url, {
        method: "POST",
        headers: {
          ...headers,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": version,
          ...(modern && { "mcp-method": method }),
          ...(!modern && session && { "mcp-session-id": session }),
        },
        body: JSON.stringify({ jsonrpc: "2.0", ...(rpcId !== null && { id: rpcId }), method, ...(body && { params: body }) }),
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!modern) session = res.headers.get("mcp-session-id") ?? session;
      if (rpcId === null) return null;
      if (res.status === 401 || res.status === 403) throw new Error(`The server refused the credentials (HTTP ${res.status}).`);
      const answer = await readAnswer(res, rpcId).catch(() => null);
      if (answer?.error) throw new RpcFailure(res.status, answer.error.code, `The server answered "${answer.error.message ?? "error"}".`, answer.error.data);
      if (!res.ok) throw new RpcFailure(res.status, undefined, `The server answered HTTP ${res.status}.`);
      if (!answer) throw new Error("The server's answer could not be read.");
      return answer.result;
    };

    const version = await negotiate(post);
    const modern = version === MODERN_VERSION;
    if (!modern) {
      await post(version, false, "initialize", { protocolVersion: version, capabilities: {}, clientInfo: CLIENT_INFO });
      await post(version, false, "notifications/initialized", undefined, true);
    }
    const scanned: ScannedTool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page++) {
      const result = (await post(version, modern, "tools/list", cursor ? { cursor } : {})) as { tools?: unknown[]; nextCursor?: string } | null;
      for (const t of result?.tools ?? []) {
        const tool = await scanTool(t);
        if (tool) scanned.push(tool);
      }
      cursor = result?.nextCursor;
      if (!cursor) break;
    }
    const tools = scanned
      .slice(0, 200)
      .map(
        (t): ListedTool => ({
          name: t.name,
          ...(t.description !== undefined && { description: t.description }),
          ...(t.readOnly && { readOnly: t.fingerprint }),
          ...(t.destructive && { destructive: t.fingerprint }),
        }),
      );
    return { ok: true, tools, scanned, complete: !cursor, version };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: message.slice(0, 500) };
  }
}

type Post = (version: string, modern: boolean, method: string, params?: Record<string, unknown>) => Promise<unknown>;

/**
 * Which version to talk: 2026-07-28 when the server answers `server/discover` (or names it among
 * the versions it supports), else the handshake of 2025-06-18. Any other answer to the modern
 * request (an old server's 400/404/405, "method not found", "not initialized") means an old server.
 */
async function negotiate(post: Post): Promise<string> {
  try {
    const found = (await post(MODERN_VERSION, true, "server/discover", {})) as { supportedVersions?: unknown } | null;
    const versions = Array.isArray(found?.supportedVersions) ? found.supportedVersions : [];
    return versions.length && !versions.includes(MODERN_VERSION) ? LEGACY_VERSION : MODERN_VERSION;
  } catch (err) {
    if (!(err instanceof RpcFailure)) throw err;
    if (err.code === UNSUPPORTED_VERSION) {
      const supported = (err.data as { supported?: unknown } | undefined)?.supported;
      if (Array.isArray(supported) && supported.includes(MODERN_VERSION)) return MODERN_VERSION;
    }
    return LEGACY_VERSION;
  }
}

/** JSON-RPC error codes MCP 2026-07-28 reserves. */
export const HEADER_MISMATCH = -32020;
export const MISSING_CLIENT_CAPABILITY = -32021;
export const UNSUPPORTED_VERSION = -32022;

/** What a 2026-07-28 request carries in params._meta instead of a handshake. */
export function modernMeta(version = MODERN_VERSION, capabilities: Record<string, unknown> = {}) {
  return {
    "io.modelcontextprotocol/protocolVersion": version,
    "io.modelcontextprotocol/clientInfo": CLIENT_INFO,
    "io.modelcontextprotocol/clientCapabilities": capabilities,
  };
}

export type RpcAnswer = { id?: unknown; result?: unknown; error?: { code?: number; message?: string; data?: unknown } };

/** The answer to request `id`, from a JSON body or from the SSE stream the server opened for it. */
export async function readAnswer(res: Response, id: unknown): Promise<RpcAnswer> {
  const type = res.headers.get("content-type") ?? "";
  if (!type.includes("text/event-stream")) return (await res.json()) as RpcAnswer;
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      // Lines end in CRLF, LF or CR; a CR at the end may be the first half of a CRLF still on its way.
      buffer += value;
      const cr = buffer.endsWith("\r") ? "\r" : "";
      buffer = buffer.slice(0, buffer.length - cr.length).replace(/\r\n?/g, "\n") + cr;
      let end: number;
      while ((end = buffer.indexOf("\n\n")) >= 0) {
        const event = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const data = event
          .split("\n")
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).trimStart())
          .join("\n");
        if (!data) continue;
        const message = JSON.parse(data) as RpcAnswer;
        if (message.id === id) return message;
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  throw new Error("The server closed the stream without answering.");
}

/**
 * Why the gateway will not call this address, or null. Only public https servers: a private or
 * local address belongs on the person's computer (a stdio connector, or their own CLI's settings).
 */
export function blockedUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "That is not a valid address.";
  }
  if (url.protocol !== "https:") return "Only https:// addresses can be connected.";
  if (url.username || url.password) return "Put credentials in a header, not in the address.";
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const local = "Myrel cannot reach a private or local address. Add it as a command on your computer instead.";
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return local;
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)) {
      return local;
    }
  }
  if (host.includes(":") && (host === "::1" || host === "::" || /^f[cd]/.test(host) || host.startsWith("fe80") || host.startsWith("::ffff:"))) return local;
  return null;
}
