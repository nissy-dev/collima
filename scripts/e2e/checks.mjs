const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47];

export function apiClient(baseUrl, cookie, fetchImpl = fetch) {
  return async function call(method, path, body) {
    const res = await fetchImpl(`${baseUrl}${path}`, {
      method,
      headers: body === undefined ? { cookie } : { cookie, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "manual",
    });
    if (!res.ok) throw new Error(`${method} ${path} returned ${res.status}`);
    return res.json();
  };
}

export async function checkScreenshot(baseUrl, cookie, buildId, snapshotId, fetchImpl = fetch) {
  const res = await fetchImpl(`${baseUrl}/img/${buildId}/${snapshotId}/current`, { headers: { cookie } });
  if (!res.ok) throw new Error(`Screenshot ${snapshotId} returned ${res.status}`);
  if (res.headers.get("content-type") !== "image/png") throw new Error("Screenshot is not a PNG");
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (PNG_SIGNATURE.some((byte, i) => bytes[i] !== byte)) throw new Error("Screenshot has no PNG signature");
  return bytes.length;
}

export function assertBuildPassed(detail, label) {
  const { status } = detail.build;
  if (status !== "passed" && status !== "accepted") throw new Error(`${label}: build is ${status}`);
  if (!(detail.counts?.total > 0)) throw new Error(`${label}: build has no snapshots`);
}

export function assertBuildsOnProject(project, expected) {
  if (project.builds.length !== expected) {
    throw new Error(`Expected ${expected} builds, found ${project.builds.length}`);
  }
}
