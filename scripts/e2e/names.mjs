import { randomBytes } from "node:crypto";

const PREFIX = "collima-e2e-";
const RUN_ID_RE = /^[0-9a-f]{8}$/;
const NAME_RE = /^collima-e2e-[0-9a-f]{8}$/;

export function newRunId() {
  return randomBytes(4).toString("hex");
}

export function e2eNames(id) {
  if (!RUN_ID_RE.test(id)) throw new Error(`Invalid run id: ${id}`);
  const name = `${PREFIX}${id}`;
  return {
    id,
    worker: name,
    database: name,
    bucket: name,
    project: `e2e-${id}`,
    workflow: `${name}-capture`,
  };
}

/** The only resources the teardown may delete: names this script created in this run. */
export function isE2eName(name) {
  return NAME_RE.test(name);
}
