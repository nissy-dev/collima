import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  api,
  buildPath,
  imagePath,
  inProgress,
  latestLoader,
  projectPath,
  SIGNED_OUT_EVENT,
  storybookPath,
  timeAgo,
} from "./api";

describe("resource paths", () => {
  it("keeps public demo reads on the isolated API", () => {
    expect(projectPath("collima-vitest", true)).toBe("/api/demo/projects/collima-vitest");
    expect(projectPath("collima", true, { q: "main" })).toBe("/api/demo/projects/collima?q=main");
    expect(buildPath("b1", true)).toBe("/api/demo/builds/b1");
    expect(imagePath("b1", 3, "diff", true)).toBe("/api/demo/img/b1/3/diff");
    expect(storybookPath("collima", true)).toBe("/api/demo/projects/collima/storybook");
  });

  it("preserves the signed-in API paths", () => {
    expect(projectPath("demo", false)).toBe("/api/projects/demo");
    expect(buildPath("b1", false)).toBe("/api/builds/b1");
    expect(imagePath("b1", 3, "diff", false)).toBe("/img/b1/3/diff");
    expect(storybookPath("demo", false)).toBe("/api/projects/demo/storybook");
  });
});

describe("timeAgo", () => {
  const NOW = Date.UTC(2026, 5, 1, 12);
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const SECOND = 1000;
  const MINUTE = 60 * SECOND;
  const HOUR = 60 * MINUTE;
  const DAY = 24 * HOUR;

  it.each([
    [0, "just now"],
    [59 * SECOND, "just now"],
    [MINUTE, "1 minute ago"],
    [59 * MINUTE, "59 minutes ago"],
    [HOUR, "1 hour ago"],
    [23 * HOUR, "23 hours ago"],
    [DAY, "1 day ago"],
    [29 * DAY, "29 days ago"],
    [45 * DAY, "1 month ago"],
    [400 * DAY, "1 year ago"],
    // Clock skew.
    [-3 * SECOND, "just now"],
  ])("%i ms ago is %s", (age, text) => {
    expect(timeAgo(NOW - age)).toBe(text);
  });
});

describe("inProgress", () => {
  it("is true only while the service is still working on a build", () => {
    expect((["uploading", "capturing", "comparing"] as const).map(inProgress)).toEqual([true, true, true]);
    expect((["passed", "pending", "accepted", "rejected", "failed"] as const).map(inProgress)).toEqual([
      false,
      false,
      false,
      false,
      false,
    ]);
  });
});

describe("latestLoader", () => {
  function deferred() {
    const pending = new Map<string, { resolve: (v: string) => void; reject: (e: unknown) => void }>();
    const load = (path: string) =>
      new Promise<string>((resolve, reject) => pending.set(path, { resolve, reject }));
    return { load, pending };
  }

  it("drops a response that arrives after a newer request was made", async () => {
    const { load, pending } = deferred();
    const loader = latestLoader(load);
    const older = loader("/before-review");
    const newer = loader("/after-review");
    pending.get("/after-review")?.resolve("reviewed");
    pending.get("/before-review")?.resolve("stale");
    expect(await newer).toEqual({ outcome: "loaded", data: "reviewed" });
    expect(await older).toEqual({ outcome: "superseded" });
  });

  it("reports the failure of the newest request only", async () => {
    const { load, pending } = deferred();
    const loader = latestLoader(load);
    const older = loader("/a");
    const newer = loader("/b");
    pending.get("/a")?.reject(new ApiError(503, "Unavailable"));
    pending.get("/b")?.reject(new ApiError(500, "Broken"));
    expect(await older).toEqual({ outcome: "superseded" });
    expect(await newer).toMatchObject({ outcome: "failed", error: { status: 500, message: "Broken" } });
  });
});

describe("api", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends JSON and returns the parsed response", async () => {
    const fetchMock = vi.fn(async () => Response.json({ status: "accepted" }));
    vi.stubGlobal("fetch", fetchMock);
    expect(
      await api("/api/builds/b1/review", {
        method: "POST",
        body: { review: "accepted" },
      }),
    ).toEqual({
      status: "accepted",
    });
    const [path, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(path).toBe("/api/builds/b1/review");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ review: "accepted" });
  });

  it("turns an error response into an ApiError carrying the server's message", async () => {
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ error: "Project not found" }, { status: 404 })),
    );
    const error = await api("/api/projects/x").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 404, message: "Project not found" });
  });

  it("tells the app when the session is gone, so that it can show the sign-in page", async () => {
    const page = new EventTarget();
    const signedOut = vi.fn();
    page.addEventListener(SIGNED_OUT_EVENT, signedOut);
    vi.stubGlobal("window", page);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ error: "Not signed in" }, { status: 401 })),
    );
    const error = await api("/api/projects").catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 401, message: "Not signed in" });
    expect(signedOut).toHaveBeenCalledOnce();
  });
});
