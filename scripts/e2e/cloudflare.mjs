const API = "https://api.cloudflare.com/client/v4";

function errorText(json) {
  const messages = (json?.errors ?? []).map((e) => `${e.code}: ${e.message}`);
  return messages.join("; ") || "no details";
}

export function cloudflareClient({ token, accountId, fetchImpl = fetch }) {
  const base = `${API}/accounts/${accountId}`;

  async function call(method, path, body) {
    const res = await fetchImpl(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.success === false) {
      throw new Error(`${method} ${path.split("?")[0]} failed with ${res.status}: ${errorText(json)}`);
    }
    return json;
  }

  return {
    async findDatabase(name) {
      const query = new URLSearchParams({ name });
      const databases = (await call("GET", `/d1/database?${query}`)).result ?? [];
      return databases.find((database) => database.name === name)?.uuid ?? null;
    },
    async createDatabase(name) {
      return (await call("POST", "/d1/database", { name })).result.uuid;
    },
    deleteDatabase(uuid) {
      return call("DELETE", `/d1/database/${uuid}`);
    },
    async query(uuid, sql, params = []) {
      return (await call("POST", `/d1/database/${uuid}/query`, { sql, params })).result;
    },
    async bucketExists(name) {
      const result = (await call("GET", "/r2/buckets")).result;
      return (result?.buckets ?? result ?? []).some((bucket) => bucket.name === name);
    },
    createBucket(name) {
      return call("POST", "/r2/buckets", { name });
    },
    deleteBucket(name) {
      return call("DELETE", `/r2/buckets/${name}`);
    },
    async listObjects(bucket, cursor) {
      const query = new URLSearchParams({ per_page: "1000" });
      if (cursor) query.set("cursor", cursor);
      return call("GET", `/r2/buckets/${bucket}/objects?${query}`);
    },
    deleteObject(bucket, key) {
      return call("DELETE", `/r2/buckets/${bucket}/objects/${encodeURIComponent(key)}`);
    },
    deleteWorker(name) {
      return call("DELETE", `/workers/scripts/${name}?force=true`);
    },
  };
}

/** Empties a bucket one page at a time, then deletes it. R2 refuses to delete a bucket that has objects. */
export async function emptyAndDeleteBucket(cf, bucket) {
  let cursor;
  do {
    const page = await cf.listObjects(bucket, cursor);
    for (const object of page.result ?? []) await cf.deleteObject(bucket, object.key);
    cursor = page.result_info?.is_truncated ? page.result_info.cursor : undefined;
  } while (cursor);
  await cf.deleteBucket(bucket);
}
