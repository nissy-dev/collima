import { describe, expect, it } from "vitest";
import { type KeyPress, shortcutKey } from "./shortcut";

const press = (key: string, over: Partial<KeyPress> = {}): KeyPress => ({
  key,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  defaultPrevented: false,
  target: { tagName: "DIV" } as unknown as EventTarget,
  ...over,
});

describe("shortcutKey", () => {
  it("answers a plain key pressed outside a control", () => {
    expect(shortcutKey(press("ArrowRight"))).toBe("ArrowRight");
    expect(shortcutKey(press("a"))).toBe("a");
  });

  it("leaves the arrow keys to the swipe slider and typing to text fields", () => {
    expect(
      shortcutKey(press("ArrowRight", { target: { tagName: "INPUT" } as unknown as EventTarget })),
    ).toBeNull();
    expect(shortcutKey(press("a", { target: { tagName: "TEXTAREA" } as unknown as EventTarget }))).toBeNull();
    expect(
      shortcutKey(
        press("a", { target: { tagName: "DIV", isContentEditable: true } as unknown as EventTarget }),
      ),
    ).toBeNull();
  });

  it("leaves browser commands and handled keys alone", () => {
    expect(shortcutKey(press("r", { metaKey: true }))).toBeNull();
    expect(shortcutKey(press("r", { ctrlKey: true }))).toBeNull();
    expect(shortcutKey(press("a", { altKey: true }))).toBeNull();
    expect(shortcutKey(press("a", { defaultPrevented: true }))).toBeNull();
  });
});
