import type { Meta, StoryObj } from "@storybook/react-vite";
import type { BuildStatus, SnapshotStatus } from "../api";
import { SnapshotChip, StatusChip } from "./Chip";

const meta = { title: "Components/Chip" } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const row = { display: "flex", gap: 8, flexWrap: "wrap" } as const;

const BUILD: BuildStatus[] = [
  "uploading",
  "capturing",
  "comparing",
  "passed",
  "pending",
  "accepted",
  "rejected",
  "failed",
];
const SNAPSHOT: SnapshotStatus[] = ["queued", "captured", "unchanged", "changed", "new", "removed", "error"];

export const BuildStatuses: Story = {
  render: () => (
    <div style={row}>
      {BUILD.map((status) => (
        <StatusChip key={status} status={status} />
      ))}
      <StatusChip status="pending" outdated />
    </div>
  ),
};

export const SnapshotStatuses: Story = {
  render: () => (
    <div style={row}>
      {SNAPSHOT.map((status) => (
        <SnapshotChip key={status} snapshot={{ status, review: null }} />
      ))}
    </div>
  ),
};

export const Reviewed: Story = {
  render: () => (
    <div style={row}>
      <SnapshotChip snapshot={{ status: "changed", review: "accepted" }} />
      <SnapshotChip snapshot={{ status: "changed", review: "rejected" }} />
    </div>
  ),
};
