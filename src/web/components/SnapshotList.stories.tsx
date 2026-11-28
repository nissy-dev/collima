import type { Meta, StoryObj } from "@storybook/react-vite";
import type { Snapshot } from "../api";
import { SAMPLE_IMAGES, SAMPLE_SNAPSHOTS } from "./fixtures";
import { SnapshotList } from "./SnapshotList";

const meta = { title: "Components/SnapshotList" } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const variant = (snapshot: Snapshot, id: number, name: string, viewport: number): Snapshot => ({
  ...snapshot,
  id,
  name,
  storyId: `${snapshot.storyId.split("--")[0]}--${name.toLowerCase()}`,
  viewport,
});

const SNAPSHOTS: Snapshot[] = [
  variant(SAMPLE_SNAPSHOTS.changed, 1, "Primary", 375),
  variant(SAMPLE_SNAPSHOTS.changed, 2, "Primary", 1280),
  variant(SAMPLE_SNAPSHOTS.accepted, 3, "A very long story name that does not fit on a narrow screen", 1280),
  variant(SAMPLE_SNAPSHOTS.new, 4, "Default", 375),
  variant(SAMPLE_SNAPSHOTS.new, 5, "Default", 1280),
  variant(SAMPLE_SNAPSHOTS.error, 6, "Loading", 1280),
];

const thumbUrl = (s: Snapshot) => (s.image ? (SAMPLE_IMAGES[s.image] ?? null) : null);

export const Grouped: Story = {
  render: () => <SnapshotList snapshots={SNAPSHOTS} thumbUrl={thumbUrl} onOpen={() => {}} />,
};

const fromCi = (snapshot: Snapshot, id: number, path: string, width: number, height: number): Snapshot => {
  const slash = path.lastIndexOf("/");
  return {
    ...snapshot,
    id,
    storyId: path,
    title: path.slice(0, slash),
    name: path.slice(slash + 1),
    viewport: 0,
    width,
    height,
  };
};

export const ScreenshotsFromCi: Story = {
  render: () => (
    <SnapshotList
      snapshots={[
        fromCi(SAMPLE_SNAPSHOTS.changed, 1, "checkout/payment-form", 1280, 720),
        fromCi(SAMPLE_SNAPSHOTS.new, 2, "checkout/summary", 375, 812),
      ]}
      thumbUrl={thumbUrl}
      onOpen={() => {}}
    />
  ),
};
