import { z } from "zod";

/**
 * A connector (remote MCP server) asking the person something in the middle of a tool call. Under
 * MCP 2026-07-28 a server answers a tool call with `resultType: "input_required"` and one or more
 * elicitation requests (a form, or a link to open); Myrel's gateway holds the call, puts each request
 * to the person as a card in the thread, and sends the call again with their answer (see
 * connectors/input.ts in the API). The card travels as a message body that is only a fenced
 * ```connector-input block of JSON.
 */

const FieldBase = {
  /** The property's name in the server's schema: the key of its value in the answer. */
  key: z.string().min(1).max(100),
  title: z.string().max(200),
  description: z.string().max(500).optional(),
  required: z.boolean().default(false),
};

const Option = z.object({ value: z.string().max(200), label: z.string().max(200) });

/** One field of a form, from the flat JSON Schema MCP allows (requestedSchema). */
export const InputField = z.discriminatedUnion("type", [
  z.object({
    ...FieldBase,
    type: z.literal("text"),
    format: z.enum(["email", "uri", "date", "date-time"]).optional(),
    minLength: z.number().int().nonnegative().optional(),
    maxLength: z.number().int().positive().optional(),
    default: z.string().max(2000).optional(),
  }),
  z.object({
    ...FieldBase,
    type: z.literal("number"),
    integer: z.boolean().default(false),
    minimum: z.number().optional(),
    maximum: z.number().optional(),
    default: z.number().optional(),
  }),
  z.object({ ...FieldBase, type: z.literal("boolean"), default: z.boolean().optional() }),
  /** One of a list. */
  z.object({ ...FieldBase, type: z.literal("choice"), options: z.array(Option).min(1).max(50), default: z.string().max(200).optional() }),
  /** Any number of a list. */
  z.object({
    ...FieldBase,
    type: z.literal("choices"),
    options: z.array(Option).min(1).max(50),
    minItems: z.number().int().nonnegative().optional(),
    maxItems: z.number().int().positive().optional(),
    default: z.array(z.string().max(200)).max(50).optional(),
  }),
]);
export type InputField = z.infer<typeof InputField>;

/** A value a person gave a field. */
export const InputValue = z.union([z.string().max(2000), z.number(), z.boolean(), z.array(z.string().max(200)).max(50)]);
export type InputValue = z.infer<typeof InputValue>;

/** accept: they answered (or, for a link, finished on the page); decline: they said no; cancel: no answer came. */
export const InputAction = z.enum(["accept", "decline", "cancel"]);
export type InputAction = z.infer<typeof InputAction>;

export const ConnectorInputCard = z.object({
  id: z.string().min(1).max(100),
  /** The connector's name in the project. */
  connector: z.string().max(200),
  /** form: fields to fill in; url: a page of the connector's to open (a sign-in, a payment), whose answer never passes through Myrel. */
  mode: z.enum(["form", "url"]),
  /** What the connector says it needs: its own words, outside text. */
  message: z.string().max(2000),
  fields: z.array(InputField).max(30).default([]),
  url: z.string().max(2000).optional(),
  /** Filled in once it is over: what was answered, by whom; `expired` when nobody answered in time or the turn ended. */
  answer: z
    .object({
      action: InputAction,
      by: z.string().max(120).optional(),
      content: z.record(z.string(), InputValue).optional(),
      expired: z.boolean().optional(),
    })
    .optional(),
});
export type ConnectorInputCard = z.infer<typeof ConnectorInputCard>;
export type ConnectorInputCardInput = z.input<typeof ConnectorInputCard>;

export const CONNECTOR_INPUT_LANG = "connector-input";

/** The message body for a connector's question. */
export function formatConnectorInput(card: ConnectorInputCardInput): string {
  return "```" + CONNECTOR_INPUT_LANG + "\n" + JSON.stringify(ConnectorInputCard.parse(card), null, 2) + "\n```";
}

/** The card a message body carries, or null when the body is not one. */
export function parseConnectorInput(body: string): ConnectorInputCard | null {
  const m = /^```connector-input\n([\s\S]*)\n```$/.exec(body.trim());
  if (!m) return null;
  try {
    const result = ConnectorInputCard.safeParse(JSON.parse(m[1]!));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

/** A person's answer from the card: accept with the form's values (none for a link), or decline. */
export const ConnectorInputAnswer = z.object({
  action: z.enum(["accept", "decline"]),
  content: z.record(z.string(), InputValue).optional(),
});
export type ConnectorInputAnswer = z.infer<typeof ConnectorInputAnswer>;

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : undefined);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/**
 * The fields of an elicitation's requestedSchema (MCP's flat object schema: strings, numbers,
 * booleans, single- and multi-select enums), or null when it asks for something else, which Myrel
 * then declines rather than show half a form.
 */
export function inputFields(schema: unknown): InputField[] | null {
  if (!isObject(schema)) return [];
  if (schema.type !== undefined && schema.type !== "object") return null;
  const properties = isObject(schema.properties) ? schema.properties : {};
  const required = new Set(Array.isArray(schema.required) ? schema.required.filter((k): k is string => typeof k === "string") : []);
  const fields: InputField[] = [];
  for (const [key, raw] of Object.entries(properties)) {
    if (!isObject(raw)) return null;
    const base = { key: key.slice(0, 100), title: str(raw.title, 200) ?? key.slice(0, 200), description: str(raw.description, 500), required: required.has(key) };
    const field = fieldOf(base, raw);
    if (!field) return null;
    const parsed = InputField.safeParse(field);
    if (!parsed.success) return null;
    fields.push(parsed.data);
    if (fields.length > 30) return null;
  }
  return fields;
}

function fieldOf(base: { key: string; title: string; description?: string; required: boolean }, raw: Json): unknown {
  const options = optionsOf(raw);
  if (raw.type === "string" && options) return { ...base, type: "choice", options, default: str(raw.default, 200) };
  if (raw.type === "string") {
    const format = ["email", "uri", "date", "date-time"].includes(raw.format as string) ? raw.format : undefined;
    return { ...base, type: "text", format, minLength: num(raw.minLength), maxLength: num(raw.maxLength), default: str(raw.default, 2000) };
  }
  if (raw.type === "number" || raw.type === "integer") {
    return { ...base, type: "number", integer: raw.type === "integer", minimum: num(raw.minimum), maximum: num(raw.maximum), default: num(raw.default) };
  }
  if (raw.type === "boolean") return { ...base, type: "boolean", default: typeof raw.default === "boolean" ? raw.default : undefined };
  if (raw.type === "array" && isObject(raw.items)) {
    const items = optionsOf(raw.items);
    if (!items) return null;
    const fallback = Array.isArray(raw.default) ? raw.default.filter((v): v is string => typeof v === "string") : undefined;
    return { ...base, type: "choices", options: items, minItems: num(raw.minItems), maxItems: num(raw.maxItems), default: fallback };
  }
  return null;
}

/** The choices of `enum` (with the legacy `enumNames`), `oneOf` or `anyOf` of `{ const, title }`; null when none. */
function optionsOf(raw: Json): { value: string; label: string }[] | null {
  if (Array.isArray(raw.enum)) {
    const names = Array.isArray(raw.enumNames) ? raw.enumNames : [];
    const values = raw.enum.filter((v): v is string => typeof v === "string");
    return values.length ? values.map((value, i) => ({ value, label: str(names[i], 200) ?? value })) : null;
  }
  const list = Array.isArray(raw.oneOf) ? raw.oneOf : Array.isArray(raw.anyOf) ? raw.anyOf : null;
  if (!list) return null;
  const options = list.filter(isObject).flatMap((o) => (typeof o.const === "string" ? [{ value: o.const, label: str(o.title, 200) ?? o.const }] : []));
  return options.length ? options : null;
}

/**
 * The values of a person's answer checked against the form: only its fields, of their type and
 * bounds, every required one given. Empty optional fields are left out. The reason, when wrong.
 */
export function checkInputContent(fields: readonly InputField[], content: Record<string, unknown> | undefined): { ok: true; content: Record<string, InputValue> } | { ok: false; error: string } {
  const out: Record<string, InputValue> = {};
  const given = content ?? {};
  for (const key of Object.keys(given)) if (!fields.some((f) => f.key === key)) return { ok: false, error: `The form has no field "${key}".` };
  for (const f of fields) {
    const v = given[f.key];
    const empty = v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length && f.type !== "choices");
    if (empty) {
      if (f.required) return { ok: false, error: `"${f.title}" is required.` };
      continue;
    }
    const wrong = { ok: false as const, error: `"${f.title}" is not valid.` };
    switch (f.type) {
      case "text":
        if (typeof v !== "string" || v.length > 2000) return wrong;
        if ((f.minLength !== undefined && v.length < f.minLength) || (f.maxLength !== undefined && v.length > f.maxLength)) return wrong;
        if (f.format === "email" && !/^[^\s@]+@[^\s@]+$/.test(v)) return wrong;
        if (f.format === "uri" && !/^[a-z][\w+.-]*:\S+$/i.test(v)) return wrong;
        if (f.format === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(v)) return wrong;
        if (f.format === "date-time" && Number.isNaN(Date.parse(v))) return wrong;
        out[f.key] = v;
        break;
      case "number":
        if (typeof v !== "number" || !Number.isFinite(v) || (f.integer && !Number.isInteger(v))) return wrong;
        if ((f.minimum !== undefined && v < f.minimum) || (f.maximum !== undefined && v > f.maximum)) return wrong;
        out[f.key] = v;
        break;
      case "boolean":
        if (typeof v !== "boolean") return wrong;
        out[f.key] = v;
        break;
      case "choice":
        if (typeof v !== "string" || !f.options.some((o) => o.value === v)) return wrong;
        out[f.key] = v;
        break;
      case "choices": {
        if (!Array.isArray(v) || !v.every((x) => typeof x === "string" && f.options.some((o) => o.value === x))) return wrong;
        const list = [...new Set(v as string[])];
        if ((f.minItems !== undefined && list.length < f.minItems) || (f.maxItems !== undefined && list.length > f.maxItems)) return wrong;
        if (f.required && !list.length) return { ok: false, error: `"${f.title}" is required.` };
        out[f.key] = list;
        break;
      }
    }
  }
  return { ok: true, content: out };
}

/** A field's answer as people read it: an option's label rather than its value, yes/no for a switch. */
export function inputValueText(field: InputField, value: InputValue | undefined, yesNo: { yes: string; no: string }): string {
  if (value === undefined) return "";
  if (field.type === "boolean") return value ? yesNo.yes : yesNo.no;
  if (field.type === "choice") return field.options.find((o) => o.value === value)?.label ?? String(value);
  if (field.type === "choices" && Array.isArray(value)) return value.map((v) => field.options.find((o) => o.value === v)?.label ?? v).join(", ");
  return String(value);
}
