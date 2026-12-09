import { describe, expect, it, vi } from "vitest";
import { menuEscape } from "../src/components/ui/menu";

const key = (k: string) => ({ key: k, preventDefault: vi.fn(), stopPropagation: vi.fn() });

describe("menuEscape", () => {
  it("closes only the menu on Escape, so the goal form around it keeps what was typed", () => {
    const close = vi.fn();
    const onKey = menuEscape(close);
    // Space opened the CLI menu, Tab moved focus to the form's Cancel button, then Escape: the
    // document's capture listener sees it first and stops it before the form's handler.
    const escape = key("Escape");
    onKey(escape);
    expect(close).toHaveBeenCalledOnce();
    expect(escape.stopPropagation).toHaveBeenCalledOnce();
    expect(escape.preventDefault).toHaveBeenCalledOnce();
  });

  it("lets every other key through", () => {
    const close = vi.fn();
    const tab = key("Tab");
    menuEscape(close)(tab);
    expect(close).not.toHaveBeenCalled();
    expect(tab.stopPropagation).not.toHaveBeenCalled();
  });
});
