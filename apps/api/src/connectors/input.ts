import { type ConnectorInputCardInput, type InputAction, type InputValue, inputFields } from "@myrel/protocol";
import { readAnswer } from "./client";

/**
 * A connector asking the person something during a tool call (MCP 2026-07-28's "multi round-trip
 * requests"): the server answers the call with `resultType: "input_required"` and elicitation
 * requests, and expects the same call again with the answers. The person is in Myrel, not at the
 * CLI's terminal, so the gateway answers these itself: it tells the server that it can ask (form and
 * link), holds the call while each question waits on a card in the thread, and sends the call again
 * with the answers. The CLI only ever sees the final result.
 */

const VERSION_META = "io.modelcontextprotocol/protocolVersion";
const CAPABILITIES_META = "io.modelcontextprotocol/clientCapabilities";

/** How many times one call is sent again with answers before the server's last word goes to the agent as it is. */
export const INPUT_ROUNDS = 3;

/** What one question came back with: MCP's ElicitResult. */
export type InputResult = { action: InputAction; content?: Record<string, InputValue> };

/** Puts one elicitation request (its params) to the person and waits for their answer. */
export type AskInput = (params: unknown) => Promise<InputResult>;

type Rpc = { jsonrpc: "2.0"; id: string | number; method: string; params: Record<string, unknown> };

/** A tool call the gateway may hold for answers: one 2026-07-28 request, sent on with Myrel's elicitation capability. */
export type HeldCall = { message: Rpc; body: string };

/**
 * The call as the gateway sends it, when it is a single 2026-07-28 tools/call: its capabilities say
 * it can ask by form and by link (whatever the CLI itself declared), so the server may ask instead of
 * failing with -32021. Null for anything else, which goes on unchanged.
 */
export function holdableCall(body: string): HeldCall | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  const m = parsed as Partial<Rpc> | null;
  if (!m || Array.isArray(m) || m.method !== "tools/call" || (typeof m.id !== "string" && typeof m.id !== "number")) return null;
  const params = m.params && typeof m.params === "object" ? m.params : null;
  const meta = params?._meta as Record<string, unknown> | undefined;
  if (!params || typeof meta?.[VERSION_META] !== "string") return null;
  const capabilities = (meta[CAPABILITIES_META] && typeof meta[CAPABILITIES_META] === "object" ? meta[CAPABILITIES_META] : {}) as Record<string, unknown>;
  const message: Rpc = {
    jsonrpc: "2.0",
    id: m.id,
    method: "tools/call",
    params: { ...params, _meta: { ...meta, [CAPABILITIES_META]: { ...capabilities, elicitation: { form: {}, url: {} } } } },
  };
  return { message, body: JSON.stringify(message) };
}

type InputRequest = { method?: unknown; params?: unknown };
type InputRequired = { resultType: "input_required"; inputRequests?: Record<string, InputRequest>; requestState?: string };

function inputRequired(result: unknown): InputRequired | null {
  const r = result as Partial<InputRequired> | null;
  return r && typeof r === "object" && r.resultType === "input_required" ? (r as InputRequired) : null;
}

/**
 * The final answer to a held call, as one JSON response with the CLI's own request id: each round of
 * questions is put to the person (`ask`), and the call sent again (`send`, with a new id) with their
 * answers and the server's requestState. Questions of another kind (sampling, roots: only asked when
 * the CLI declared them) and a refused retry go to the CLI as they came. Null when the first answer
 * cannot be read, so the caller passes the server's response on untouched.
 */
export async function answerHeldCall(first: Response, call: HeldCall, send: (body: string) => Promise<Response>, ask: AskInput): Promise<Response | null> {
  const id = call.message.id;
  let answer = await readAnswer(first, id).catch(() => null);
  if (!answer) return null;
  for (let round = 1; round <= INPUT_ROUNDS; round++) {
    const needed = inputRequired(answer.result);
    if (!needed) break;
    const requests = Object.entries(needed.inputRequests ?? {});
    if (requests.some(([, r]) => r?.method !== "elicitation/create")) break;
    const inputResponses: Record<string, InputResult> = {};
    for (const [key, request] of requests) inputResponses[key] = await ask(request.params);
    // The same call, a new id (MCP asks for one per request), with the answers.
    const retryId = `${id}:myrel:${round}`;
    const retry = {
      ...call.message,
      id: retryId,
      params: { ...call.message.params, inputResponses, ...(needed.requestState !== undefined && { requestState: needed.requestState }) },
    };
    const res = await send(JSON.stringify(retry));
    if (res.status !== 200) {
      const text = await res.text();
      return new Response(text.replaceAll(JSON.stringify(retryId), JSON.stringify(id)), { status: res.status, headers: { "content-type": res.headers.get("content-type") ?? "application/json" } });
    }
    answer = await readAnswer(res, retryId).catch(() => null);
    if (!answer) return Response.json({ jsonrpc: "2.0", id, error: { code: -32000, message: "The connector's answer could not be read." } }, { status: 502 });
  }
  return Response.json({ jsonrpc: "2.0", id, ...(answer.error ? { error: answer.error } : { result: answer.result }) });
}

/**
 * The card for one elicitation request (its params), or null when Myrel cannot show it (a schema
 * with nested fields, a link that is not https), which is then declined.
 */
export function inputCard(id: string, connector: string, params: unknown): ConnectorInputCardInput | null {
  const p = (params && typeof params === "object" ? params : {}) as Record<string, unknown>;
  const message = typeof p.message === "string" ? p.message.slice(0, 2000) : "";
  if (p.mode === "url") {
    const url = typeof p.url === "string" ? p.url : "";
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return null;
    }
    if (parsed.protocol !== "https:" || url.length > 2000) return null;
    return { id, connector, mode: "url", message, url };
  }
  const fields = inputFields(p.requestedSchema);
  if (!fields) return null;
  return { id, connector, mode: "form", message, fields };
}

/** The notification while a connector's question waits: no words of the connector's own, which are outside text. */
export function inputNotice(connector: string, language: string): string {
  return language === "tr" ? `${connector} bir soru soruyor ve cevabını bekliyor.` : `${connector} is asking you something and waits for your answer.`;
}
