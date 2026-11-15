// Source strings, each an expression: toString() would include bundler helpers (e.g. __name) the page lacks.

export const INSTALL_RENDER_WATCHER = `(() => {
  window.__vrt = "";
  const timer = setInterval(() => {
    const channel = window.__STORYBOOK_ADDONS_CHANNEL__;
    if (!channel) return;
    clearInterval(timer);
    const fail = (label) => (err) => {
      const message = (err && (err.message || err.description || err.title)) || "";
      window.__vrt = "error:" + label + (message ? ": " + message : "");
    };
    channel.on("storyRendered", () => { if (!window.__vrt) window.__vrt = "ok"; });
    channel.on("storyErrored", fail("Story errored"));
    channel.on("storyThrewException", fail("Story threw"));
    channel.on("playFunctionThrewException", fail("Play function threw"));
    channel.on("storyMissing", fail("Story missing"));
  }, 5);
})()`;

export const RENDER_STATE = `(() => {
  if (window.__vrt) return window.__vrt;
  const cls = document.body && document.body.classList;
  if (!cls) return "";
  if (cls.contains("sb-show-errordisplay")) {
    const el = document.querySelector("#error-message");
    const text = (el && el.textContent) || "";
    return "error:Story failed to render" + (text ? ": " + text.slice(0, 500) : "");
  }
  if (cls.contains("sb-show-nopreview")) return "error:No preview for this story";
  return "";
})()`;

/** Old Storybook never emits the channel events. */
export const LOOKS_RENDERED = `(() => {
  const cls = document.body && document.body.classList;
  return Boolean(cls && cls.contains("sb-show-main") && !cls.contains("sb-show-preparing-story"));
})()`;

export const SETTLE = `(async () => {
  const style = document.createElement("style");
  style.textContent = "*, *::before, *::after {" +
    "animation-delay: 0s !important; animation-duration: 0s !important;" +
    "transition-delay: 0s !important; transition-duration: 0s !important;" +
    "caret-color: transparent !important; scroll-behavior: auto !important; }";
  document.head.appendChild(style);

  const timeout = new Promise((resolve) => setTimeout(resolve, 5000));
  const images = Array.from(document.images)
    .filter((img) => !img.complete)
    .map((img) => new Promise((resolve) => {
      img.addEventListener("load", resolve);
      img.addEventListener("error", resolve);
    }));
  const fonts = document.fonts ? document.fonts.ready : null;
  await Promise.race([Promise.all([fonts, ...images]), timeout]);
  // Two frames paint the frozen styles; the timer covers a page with no frames.
  await new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(resolve));
    setTimeout(resolve, 500);
  });

  // A short page uses the content box; a scrolling or stretched page keeps scrollHeight.
  const doc = document.documentElement;
  let height = doc.scrollHeight > window.innerHeight ? doc.scrollHeight : doc.getBoundingClientRect().height;
  // Fixed and absolute boxes do not increase scrollHeight.
  const elements = document.body.querySelectorAll("*");
  if (elements.length <= 5000) {
    for (const el of elements) {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) height = Math.max(height, rect.bottom + window.scrollY);
    }
  }
  return String(Math.max(1, Math.ceil(height)));
})()`;
