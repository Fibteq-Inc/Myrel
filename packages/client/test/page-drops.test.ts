import { describe, expect, it, vi } from "vitest";
import { keepDropsInPage } from "../src/page-drops";

type Listener = (e: DragEvent) => void;

function fakeWindow() {
  const listeners = new Map<string, Listener>();
  const win = {
    addEventListener: (type: string, fn: Listener) => listeners.set(type, fn),
    removeEventListener: (type: string) => listeners.delete(type),
  } as unknown as Window;
  const drag = (type: "dragover" | "drop", types: string[], { target = { tagName: "DIV" } as object, handled = false } = {}) => {
    const event = { defaultPrevented: handled, preventDefault: vi.fn(), target, dataTransfer: { types, dropEffect: "move" } };
    listeners.get(type)?.(event as unknown as DragEvent);
    return event;
  };
  return { win, drag };
}

const LINK = ["text/uri-list", "text/html"];

describe("keepDropsInPage", () => {
  it("refuses a file or link nothing on the page takes", () => {
    const { win, drag } = fakeWindow();
    keepDropsInPage(win);
    for (const type of ["dragover", "drop"] as const) {
      for (const types of [["Files"], LINK]) {
        const event = drag(type, types);
        expect(event.preventDefault).toHaveBeenCalled();
        expect(event.dataTransfer.dropEffect).toBe("none");
      }
    }
  });

  it("leaves a drag the page handles as the page set it", () => {
    const { win, drag } = fakeWindow();
    keepDropsInPage(win);
    const event = drag("dragover", ["Files"], { handled: true });
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(event.dataTransfer.dropEffect).toBe("move");
  });

  it("leaves dragged text alone, and links over text fields and files over file inputs", () => {
    const { win, drag } = fakeWindow();
    keepDropsInPage(win);
    expect(drag("drop", ["text/plain"]).preventDefault).not.toHaveBeenCalled();
    const text = { tagName: "INPUT", type: "text" };
    const file = { tagName: "INPUT", type: "file" };
    const area = { tagName: "TEXTAREA" };
    expect(drag("drop", LINK, { target: text }).preventDefault).not.toHaveBeenCalled();
    expect(drag("drop", LINK, { target: area }).preventDefault).not.toHaveBeenCalled();
    expect(drag("drop", ["Files"], { target: file }).preventDefault).not.toHaveBeenCalled();
    expect(drag("drop", ["Files"], { target: area }).preventDefault).toHaveBeenCalled();
    expect(drag("drop", ["Files"], { target: text }).preventDefault).toHaveBeenCalled();
  });

  it("stops when undone", () => {
    const { win, drag } = fakeWindow();
    keepDropsInPage(win)();
    expect(drag("drop", ["Files"]).preventDefault).not.toHaveBeenCalled();
  });
});
