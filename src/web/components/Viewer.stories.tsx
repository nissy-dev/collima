import type { Meta, StoryObj } from "@storybook/react-vite";
import { SAMPLE_SNAPSHOTS, sampleImageUrl } from "./fixtures";
import { Viewer } from "./Viewer";

const list = Object.values(SAMPLE_SNAPSHOTS).filter((s) => s.review === null);
const noop = () => {};

const meta = {
  title: "Components/Viewer",
  component: Viewer,
  parameters: { layout: "fullscreen" },
  args: {
    snapshot: SAMPLE_SNAPSHOTS.changed,
    list,
    imageUrl: sampleImageUrl,
    canReview: true,
    onNavigate: noop,
    onClose: noop,
    onReview: noop,
  },
} satisfies Meta<typeof Viewer>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Highlight: Story = {};
export const SideBySide: Story = { args: { initialMode: "side" } };
export const Swipe: Story = { args: { initialMode: "swipe" } };
export const Accepted: Story = { args: { snapshot: SAMPLE_SNAPSHOTS.accepted } };
export const NewSnapshot: Story = { args: { snapshot: SAMPLE_SNAPSHOTS.new } };
export const RemovedSnapshot: Story = { args: { snapshot: SAMPLE_SNAPSHOTS.removed } };
export const RenderError: Story = { args: { snapshot: SAMPLE_SNAPSHOTS.error } };
export const ReadOnly: Story = { args: { canReview: false } };
