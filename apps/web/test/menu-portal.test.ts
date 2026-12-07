import { afterEach, describe, expect, it, vi } from "vitest";
import { portalTarget } from "../src/components/ui/menu";

/** An element inside the given ancestors (nearest first), answering `closest` for "tag" and "tag[open]". */
function inside(...ancestors: { tag: string; open?: boolean }[]) {
  return {
    closest(selector: string) {
      const [, tag, open] = /^(\w+)(\[open\])?$/.exec(selector) ?? [];
      return ancestors.find((a) => a.tag === tag && (!open || a.open)) ?? null;
    },
  } as unknown as Element;
}

describe("portalTarget", () => {
  const body = { tag: "body" };
  afterEach(() => vi.unstubAllGlobals());

  it("opens a menu inside the modal dialog it sits in, so it is not drawn behind it", () => {
    vi.stubGlobal("document", { body });
    const dialog = { tag: "dialog", open: true };
    // The ⋯ of a computer in project settings › Work: the settings dialog holds it.
    expect(portalTarget(inside({ tag: "div" }, dialog, body))).toBe(dialog);
  });

  it("opens on the page outside a dialog, or when the dialog is closed", () => {
    vi.stubGlobal("document", { body });
    expect(portalTarget(inside({ tag: "div" }, body))).toBe(body);
    expect(portalTarget(inside({ tag: "dialog", open: false }, body))).toBe(body);
    expect(portalTarget(null)).toBe(body);
  });
});
