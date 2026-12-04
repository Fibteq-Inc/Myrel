import { describe, expect, it } from "vitest";
import { checkInputContent, formatConnectorInput, inputFields, inputValueText, parseConnectorInput } from "../src/connector-input";

describe("connector input forms", () => {
  it("reads every field type MCP's flat schema allows", () => {
    const fields = inputFields({
      type: "object",
      properties: {
        name: { type: "string", title: "Name", minLength: 2 },
        email: { type: "string", format: "email" },
        age: { type: "integer", minimum: 0, maximum: 150 },
        ok: { type: "boolean", default: true },
        size: { type: "string", oneOf: [{ const: "s", title: "Small" }, { const: "l", title: "Large" }] },
        color: { type: "string", enum: ["red", "blue"], enumNames: ["Red", "Blue"] },
        tags: { type: "array", items: { anyOf: [{ const: "a", title: "A" }, { const: "b", title: "B" }] }, maxItems: 2 },
      },
      required: ["name", "size"],
    });
    expect(fields?.map((f) => [f.key, f.type, f.required])).toEqual([
      ["name", "text", true],
      ["email", "text", false],
      ["age", "number", false],
      ["ok", "boolean", false],
      ["size", "choice", true],
      ["color", "choice", false],
      ["tags", "choices", false],
    ]);
    expect(fields?.[4]).toMatchObject({ options: [{ value: "s", label: "Small" }, { value: "l", label: "Large" }] });
    expect(fields?.[5]).toMatchObject({ options: [{ value: "red", label: "Red" }, { value: "blue", label: "Blue" }] });
  });

  it("refuses a schema it cannot show whole", () => {
    expect(inputFields({ type: "object", properties: { nested: { type: "object", properties: {} } } })).toBeNull();
    expect(inputFields({ type: "array" })).toBeNull();
    expect(inputFields(undefined)).toEqual([]);
  });

  it("checks an answer against the form", () => {
    const fields = inputFields({
      type: "object",
      properties: {
        name: { type: "string", minLength: 2 },
        age: { type: "integer", minimum: 0 },
        size: { type: "string", enum: ["s", "l"] },
        tags: { type: "array", items: { enum: ["a", "b"] } },
      },
      required: ["name"],
    })!;
    expect(checkInputContent(fields, { name: "Ada", age: 36, size: "l", tags: ["a", "a"] })).toEqual({ ok: true, content: { name: "Ada", age: 36, size: "l", tags: ["a"] } });
    expect(checkInputContent(fields, { name: "Ada", age: "" })).toEqual({ ok: true, content: { name: "Ada" } });
    expect(checkInputContent(fields, {})).toMatchObject({ ok: false, error: expect.stringContaining("required") });
    expect(checkInputContent(fields, { name: "A" })).toMatchObject({ ok: false });
    expect(checkInputContent(fields, { name: "Ada", age: 1.5 })).toMatchObject({ ok: false });
    expect(checkInputContent(fields, { name: "Ada", size: "xl" })).toMatchObject({ ok: false });
    expect(checkInputContent(fields, { name: "Ada", extra: 1 })).toMatchObject({ ok: false });
  });

  it("travels as a message body and reads back", () => {
    const fields = inputFields({ type: "object", properties: { ok: { type: "boolean" }, size: { type: "string", enum: ["s"], enumNames: ["Small"] } } })!;
    const body = formatConnectorInput({ id: "in_1", connector: "Linear", mode: "form", message: "Which size?", fields });
    expect(parseConnectorInput(body)).toMatchObject({ id: "in_1", connector: "Linear", fields: [{ key: "ok" }, { key: "size" }] });
    expect(parseConnectorInput("hello")).toBeNull();
    const yesNo = { yes: "Yes", no: "No" };
    expect(inputValueText(fields[0]!, true, yesNo)).toBe("Yes");
    expect(inputValueText(fields[1]!, "s", yesNo)).toBe("Small");
  });
});
