import { describe, expect, it, vi } from "vitest";
import { keepEscapeInPage } from "../src/escape-key";

type Listener = (e: Event) => void;

interface Press {
  key?: string;
  isComposing?: boolean;
  target?: unknown;
  /** The page's own handlers, between the window's capture and bubble listeners. */
  page?: (e: KeyboardEvent) => void;
}

/** A window that dispatches a keydown the way the DOM does: capture on the window, the page, bubble on the window. */
function fakeWindow(dialogs: unknown[] = []) {
  const capture: Listener[] = [];
  let bubble: Listener[] = [];
  const timers: (() => void)[] = [];
  const win = {
    document: { querySelectorAll: () => dialogs },
    addEventListener: (_type: string, fn: Listener, useCapture?: boolean) => (useCapture ? capture : bubble).push(fn),
    removeEventListener: (_type: string, fn: Listener, useCapture?: boolean) => {
      if (useCapture) capture.splice(capture.indexOf(fn), 1);
      else bubble = bubble.filter((l) => l !== fn);
    },
    setTimeout: (fn: () => void) => timers.push(fn),
  };
  const press = ({ key = "Escape", isComposing = false, target = null, page }: Press = {}) => {
    let stopped = false;
    const event = {
      key,
      isComposing,
      target,
      defaultPrevented: false,
      preventDefault: vi.fn(() => {
        event.defaultPrevented = true;
      }),
      stopPropagation: () => {
        stopped = true;
      },
    };
    const e = event as unknown as KeyboardEvent;
    for (const fn of [...capture]) fn(e);
    page?.(e);
    if (!stopped) for (const fn of [...bubble]) fn(e);
    for (const fn of timers.splice(0)) fn();
    return event;
  };
  return { win: win as unknown as Window, press, bubble: () => bubble };
}

function fakeDialog(cancelled = false) {
  return {
    dispatchEvent: vi.fn((e: Event) => {
      expect(e.type).toBe("cancel");
      expect(e.cancelable).toBe(true);
      return !cancelled;
    }),
    close: vi.fn(),
  };
}

describe("keepEscapeInPage", () => {
  it("cancels an Escape the page left alone", () => {
    const { win, press } = fakeWindow();
    keepEscapeInPage(win);
    expect(press().preventDefault).toHaveBeenCalled();
  });

  it("lets the page's own listeners, the window's included, see the Escape uncancelled", () => {
    const { win, press } = fakeWindow();
    keepEscapeInPage(win);
    let seen: boolean | undefined;
    // Added after keepEscapeInPage, like the home page's listener for closing its thread.
    win.addEventListener("keydown", (e) => {
      seen = e.defaultPrevented;
    });
    press();
    expect(seen).toBe(false);
  });

  it("leaves an Escape the page cancelled or stopped, and other keys, alone", () => {
    const { win, press, bubble } = fakeWindow();
    keepEscapeInPage(win);
    const handled = press({ page: (e) => e.preventDefault() });
    expect(handled.preventDefault).toHaveBeenCalledTimes(1);
    press({ page: (e) => e.stopPropagation() });
    expect(press({ key: "Enter" }).preventDefault).not.toHaveBeenCalled();
    expect(press({ isComposing: true }).preventDefault).not.toHaveBeenCalled();
    // Nothing waits for a later event.
    expect(bubble()).toHaveLength(0);
  });

  it("lets WebKit clear a search box with text", () => {
    const { win, press } = fakeWindow();
    keepEscapeInPage(win);
    const search = { tagName: "INPUT", type: "search", value: "pr" };
    expect(press({ target: search }).preventDefault).not.toHaveBeenCalled();
    expect(press({ target: { ...search, value: "" } }).preventDefault).toHaveBeenCalled();
  });

  it("closes the modal dialog the Escape came from, as WebKit would", () => {
    const behind = fakeDialog();
    const top = fakeDialog();
    const { win, press } = fakeWindow([behind, top]);
    keepEscapeInPage(win);
    press({ target: { closest: () => top } });
    expect(top.close).toHaveBeenCalled();
    expect(behind.close).not.toHaveBeenCalled();
  });

  it("closes the last open dialog when focus is on the page, unless its cancel event was cancelled", () => {
    const behind = fakeDialog();
    const top = fakeDialog(true);
    const { win, press } = fakeWindow([behind, top]);
    keepEscapeInPage(win);
    press();
    expect(top.dispatchEvent).toHaveBeenCalled();
    expect(top.close).not.toHaveBeenCalled();
    expect(behind.close).not.toHaveBeenCalled();
  });

  it("stops when undone", () => {
    const { win, press } = fakeWindow();
    const undo = keepEscapeInPage(win);
    undo();
    expect(press().preventDefault).not.toHaveBeenCalled();
  });
});
