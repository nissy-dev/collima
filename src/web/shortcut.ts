export interface KeyPress {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  defaultPrevented: boolean;
  target: EventTarget | null;
}

const TYPING = new Set(["INPUT", "TEXTAREA", "SELECT"]);
const SLIDER_KEYS = new Set([
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

interface Control {
  tagName: string;
  type?: string;
  isContentEditable?: boolean;
}

function ownsKey(target: EventTarget | null, key: string): boolean {
  if (!target || typeof target !== "object" || !("tagName" in target)) return false;
  const element = target as Control;
  if (element.tagName === "INPUT" && element.type === "range") return SLIDER_KEYS.has(key);
  return TYPING.has(element.tagName) || element.isContentEditable === true;
}

/** The key a viewer shortcut answers to, or null when the key belongs to a control or a browser command. */
export function shortcutKey(event: KeyPress): string | null {
  if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return null;
  if (ownsKey(event.target, event.key)) return null;
  return event.key;
}
