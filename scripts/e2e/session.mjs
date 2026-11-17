export const SESSION_COOKIE = "vrt_session";
const TTL_SECONDS = 60 * 60;
const encoder = new TextEncoder();

function b64urlEncode(text) {
  return btoa(String.fromCharCode(...encoder.encode(text)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

function toHex(buffer) {
  return [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * A session cookie the Worker accepts, signed with the deployment's signing key (see src/worker/auth.ts).
 * The E2E deployment has no sign-in method configured, so this is the only way in, and it is only used
 * on a deployment this script created.
 */
export async function e2eSessionCookie(signingKey, identity, nowMs = Date.now()) {
  const payload = b64urlEncode(JSON.stringify({ ...identity, exp: Math.floor(nowMs / 1000) + TTL_SECONDS }));
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(signingKey),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = toHex(await crypto.subtle.sign("HMAC", key, encoder.encode(`session:${payload}`)));
  return `${SESSION_COOKIE}=${payload}.${signature}`;
}
