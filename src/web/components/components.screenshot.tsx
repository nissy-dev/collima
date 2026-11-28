import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import { page } from "vitest/browser";
import "../global.css";
import { Button } from "./Button";
import { StatusChip } from "./Chip";
import { DEMO_DIFF, SAMPLE_IMAGES, SAMPLE_SNAPSHOTS } from "./fixtures";
import { Row, RowMain, Rows } from "./Rows";
import { SnapshotList } from "./SnapshotList";
import { Muted } from "./Text";

let root: Root | null = null;

afterEach(() => {
  root?.unmount();
  root = null;
  document.body.replaceChildren();
});

function show(ui: ReactNode) {
  const frame = document.createElement("div");
  frame.dataset.testid = "frame";
  frame.style.cssText = "padding: 16px; width: 640px; background: var(--bg, #fff)";
  document.body.append(frame);
  root = createRoot(frame);
  flushSync(() => root?.render(ui));
  return page.getByTestId("frame");
}

test("buttons", async () => {
  const frame = show(
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
      <Button variant="primary">{DEMO_DIFF ? "Create a project" : "Create project"}</Button>
      <Button>Replace upload token</Button>
      <Button variant="accept">Accept</Button>
      <Button variant="reject">Reject</Button>
    </div>,
  );
  await expect.element(frame).toMatchScreenshot("components/buttons");
});

test("status chips", async () => {
  const frame = show(
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
      {(["passed", "pending", "accepted", "rejected", "failed", "capturing"] as const).map((status) => (
        <StatusChip key={status} status={status} />
      ))}
    </div>,
  );
  await expect.element(frame).toMatchScreenshot("components/status-chips");
});

test("project rows", async () => {
  const frame = show(
    <Rows>
      <Row href="#checkout">
        <RowMain title="checkout" detail={DEMO_DIFF ? "Screenshots from CI, acme/checkout" : "Storybook"} />
        <Muted>{DEMO_DIFF ? "3 builds, last 5 minutes ago" : "No builds yet"}</Muted>
        <StatusChip status={DEMO_DIFF ? "accepted" : "pending"} />
      </Row>
    </Rows>,
  );
  await expect.element(frame).toMatchScreenshot("pages/project-rows");
});

test("snapshot list", async () => {
  const thumb = (key: string | null) => (key ? (SAMPLE_IMAGES[key] ?? null) : null);
  const frame = show(
    <SnapshotList
      snapshots={[SAMPLE_SNAPSHOTS.changed, SAMPLE_SNAPSHOTS.new, SAMPLE_SNAPSHOTS.accepted]}
      thumbUrl={(s) => thumb(s.image)}
      onOpen={() => {}}
    />,
  );
  await expect.element(frame).toMatchScreenshot("pages/snapshot-list");
});
