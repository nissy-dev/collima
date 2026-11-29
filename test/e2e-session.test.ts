import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { e2eSessionCookie } from "../scripts/e2e/session.mjs";
import { forgetSigningKey } from "../src/worker/secret";
import { call, createTestEnv, type Json, type TestEnv } from "./helpers";

const KEY = "e2e-deployment-signing-key";
const UPLOADER = { sub: "github:e2e", name: "e2e", provider: "github" };

let t: TestEnv;

beforeAll(async () => {
  t = await createTestEnv();
});
afterAll(() => t.dispose());
beforeEach(async () => {
  await t.reset();
  forgetSigningKey();
  await t.env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('signing_key', ?)")
    .bind(KEY)
    .run();
});

describe("E2E session cookie", () => {
  it("is accepted by the deployed Worker as the identity it was signed for", async () => {
    const cookie = await e2eSessionCookie(KEY, UPLOADER);
    const body = (await (await call(t, "/api/me", { cookie })).json()) as Json;
    expect(body.identity).toEqual(UPLOADER);
  });

  it("is refused when signed with another deployment's key", async () => {
    const cookie = await e2eSessionCookie("some-other-key", UPLOADER);
    const body = (await (await call(t, "/api/me", { cookie })).json()) as Json;
    expect(body.identity).toBeNull();
  });
});
