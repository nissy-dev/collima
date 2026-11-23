export interface KeyPress {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  defaultPrevented: boolean;
  target: EventTarget | null;
}

const TYPING = new Set(["INPUT", "TEXTAREA", "SELECT"]);

function isTypingTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object" || !("tagName" in target)) return false;
  const element = target as { tagName: string; isContentEditable?: boolean };
  return TYPING.has(element.tagName) || element.isContentEditable === true;
}

/** The key a viewer shortcut answers to, or null when the key belongs to a control or a browser command. */
export function shortcutKey(event: KeyPress): string | null {
  if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return null;
  if (isTypingTarget(event.target)) return null;
  return event.key;
}
