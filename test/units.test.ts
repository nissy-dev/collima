import { describe, expect, it } from "vitest";
import type { Env } from "../src/worker/env";
import { limits, utcDay } from "../src/worker/limits";
import { forgetSigningKey } from "../src/worker/secret";
import {
  capturePath,
  captureToken,
  keys,
  storybookPath,
  VIEW_LINK_MS,
  viewTokenLifetime,
} from "../src/worker/storage";
import { contentTypeFor, hmacHex, randomHex, safeEqual, sha256Hex } from "../src/worker/util";
import { createTestEnv } from "./helpers";

describe("util", () => {
  it("hashes strings and bytes alike", async () => {
    const expected = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    expect(await sha256Hex("abc")).toBe(expected);
    expect(await sha256Hex(new TextEncoder().encode("abc"))).toBe(expected);
  });

  it("matches RFC 4231 test case 2", async () => {
    expect(await hmacHex("Jefe", "what do ya want for nothing?")).toBe(
      "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843",
    );
  });

  it("compares strings of any length", async () => {
    expect(await safeEqual("secret", "secret")).toBe(true);
    expect(await safeEqual("secret", "secreT")).toBe(false);
    expect(await safeEqual("secret", "secret-and-more")).toBe(false);
    expect(await safeEqual("", "")).toBe(true);
  });

  it("generates random hex of the requested size", () => {
    expect(randomHex(8)).toMatch(/^[0-9a-f]{16}$/);
    expect(randomHex(8)).not.toBe(randomHex(8));
  });

  it.each([
    ["index.html", "text/html; charset=utf-8"],
    ["assets/app-BX3.JS", "text/javascript; charset=utf-8"],
    ["assets/app.js.map", "application/json; charset=utf-8"],
    ["fonts/inter.woff2", "font/woff2"],
    ["logo.svg", "image/svg+xml"],
    ["no-extension", "application/octet-stream"],
    ["archive.unknown", "application/octet-stream"],
  ])("serves %s as %s", (path, type) => {
    expect(contentTypeFor(path)).toBe(type);
  });
});

describe("storage", () => {
  it("keeps the objects of different projects apart", () => {
    expect(keys.file("demo", "abc")).toBe("files/demo/abc");
    expect(keys.snapshotImage("b1", 7, "diff")).toBe("builds/b1/snapshots/7/diff.png");
    expect(keys.manifest("b1")).toBe("builds/b1/manifest.json");
    expect(keys.manifest("b1").startsWith(keys.buildPrefix("b1"))).toBe(true);
  });

  it("signs a Storybook link per build and per signing key, and lets it expire", async () => {
    const { env } = await createTestEnv();
    const at = Date.UTC(2026, 0, 1, 10, 30);
    const path = await storybookPath(env, "b1", at);
    expect(path).toMatch(/^\/_sb\/b1\/\d+-[0-9a-f]{40}\/$/);
    expect(await storybookPath(env, "b1", at + 20 * 60_000), "the same within the hour").toBe(path);
    const token = path.split("/")[3] ?? "";

    expect(await viewTokenLifetime(env, "b1", token, at)).toBe(VIEW_LINK_MS + 30 * 60_000);
    expect(await viewTokenLifetime(env, "b1", token, at + VIEW_LINK_MS + 30 * 60_000)).toBe(0);
    expect(await viewTokenLifetime(env, "b2", token, at), "only its own build").toBeNull();
    const [expiresAt, signature] = token.split("-");
    expect(
      await viewTokenLifetime(env, "b1", `${Number(expiresAt) + 3_600_000}-${signature}`, at),
      "the expiry is signed",
    ).toBeNull();

    await env.DB.prepare("DELETE FROM settings WHERE key = 'signing_key'").run();
    forgetSigningKey();
    expect(await viewTokenLifetime(env, "b1", token, at)).toBeNull();
  });

  it("signs a capture link with the key of one capture", async () => {
    const { env } = await createTestEnv();
    const token = await captureToken(env, "b1", "k1");
    expect(token).toMatch(/^[0-9a-f]{40}$/);
    expect(await captureToken(env, "b1", "k2")).not.toBe(token);
    expect(await captureToken(env, "b2", "k1")).not.toBe(token);
    expect(await capturePath(env, "b1", "k1")).toBe(`/_capture/b1/${token}/`);
  });
});

describe("limits", () => {
  it("has defaults that stay within what Workers Paid includes", () => {
    expect(limits({} as Env)).toEqual({
      browsers: 2,
      pages: 4,
      maxConcurrentBrowsers: 10,
      browserMinutesPerDay: 120,
      maxSnapshotsPerBuild: 5000,
      maxBuildBytes: 300 * 1024 * 1024,
      maxImageBytes: 20 * 1024 * 1024,
      uploadBytesPerDay: 2000 * 1024 * 1024,
      maxBuildsPerDay: 500,
      maxSnapshotsPerDay: 50_000,
      retentionDays: 30,
      branchIdleDays: 7,
      branchKeepDays: 7,
    });
  });

  it("reads the configured values", () => {
    const env = {
      CAPTURE_BROWSERS: "4",
      CAPTURE_PAGES: "6",
      MAX_BUILD_MB: "50",
      RETENTION_DAYS: "7",
      BRANCH_IDLE_DAYS: "14",
      BRANCH_KEEP_DAYS: "3",
    } as Env;
    expect(limits(env)).toMatchObject({
      browsers: 4,
      pages: 6,
      maxBuildBytes: 50 * 1024 * 1024,
      retentionDays: 7,
      branchIdleDays: 14,
      branchKeepDays: 3,
    });
  });

  it("falls back to the default for values that would disable a limit", () => {
    const env = {
      CAPTURE_BROWSERS: "0",
      CAPTURE_PAGES: "-3",
      BROWSER_MINUTES_PER_DAY: "unlimited",
      MAX_SNAPSHOTS_PER_BUILD: "",
    } as Env;
    expect(limits(env)).toMatchObject({
      browsers: 2,
      pages: 4,
      browserMinutesPerDay: 120,
      maxSnapshotsPerBuild: 5000,
    });
  });

  it("never lets one build open more browsers than the account may", () => {
    expect(limits({ CAPTURE_BROWSERS: "16" } as Env)).toMatchObject({
      browsers: 10,
      maxConcurrentBrowsers: 10,
    });
  });

  it("clamps values that are out of range", () => {
    const env = {
      CAPTURE_BROWSERS: "1000",
      CAPTURE_PAGES: "1000",
      MAX_CONCURRENT_BROWSERS: "100000",
      MAX_IMAGE_MB: "1000",
    } as Env;
    expect(limits(env)).toMatchObject({
      browsers: 64,
      pages: 16,
      maxConcurrentBrowsers: 200,
      maxImageBytes: 95 * 1024 * 1024,
    });
  });

  it("counts days in UTC", () => {
    expect(utcDay(Date.UTC(2026, 0, 31, 23, 59, 59))).toBe("2026-01-31");
    expect(utcDay(Date.UTC(2026, 1, 1, 0, 0, 0))).toBe("2026-02-01");
  });
});
