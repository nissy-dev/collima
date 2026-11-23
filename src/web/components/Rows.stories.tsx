import type { Meta, StoryObj } from "@storybook/react-vite";
import { SnapshotChip, StatusChip } from "./Chip";
import { DEMO_DIFF, SAMPLE_SNAPSHOTS, sampleImageUrl } from "./fixtures";
import { Row, RowMain, Rows, Thumb } from "./Rows";
import { Muted } from "./Text";

const meta = { title: "Components/Rows" } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const Projects: Story = {
  render: () => (
    <Rows>
      <Row href="#design-system">
        <RowMain title="design-system" detail="acme/design-system" />
        <Muted>42 builds, last 3 hours ago</Muted>
        <StatusChip status={DEMO_DIFF ? "accepted" : "pending"} />
      </Row>
      <Row href="#checkout">
        <RowMain title="checkout" detail={DEMO_DIFF ? "acme/checkout" : undefined} />
        <Muted>{DEMO_DIFF ? "3 builds, last 5 minutes ago" : "No builds yet"}</Muted>
        {DEMO_DIFF && <StatusChip status="passed" />}
      </Row>
    </Rows>
  ),
};

export const Builds: Story = {
  render: () => (
    <Rows>
      <Row href="#b3">
        <Muted numeric>#3</Muted>
        <RowMain
          title="Make the primary button green"
          detail="feature/green-button at 3333333, pull request #12"
        />
        <Muted numeric>2 of 6 changed</Muted>
        <Muted>just now</Muted>
        <StatusChip status="pending" />
      </Row>
      <Row href="#b2">
        <Muted numeric>#2</Muted>
        <RowMain
          title="A very long commit subject that does not fit on one line and has to be cut off with an ellipsis at some point"
          detail="main at 2222222"
        />
        <Muted numeric>6 snapshots</Muted>
        <Muted>2 days ago</Muted>
        <StatusChip status="passed" />
      </Row>
    </Rows>
  ),
};

export const Snapshots: Story = {
  render: () => (
    <Rows>
      {Object.values(SAMPLE_SNAPSHOTS).map((s) => {
        const src = s.image
          ? sampleImageUrl(s.id, "current")
          : s.baseline
            ? sampleImageUrl(s.id, "baseline")
            : null;
        return (
          <Row key={`${s.id}-${s.review}`} onClick={() => {}}>
            <Thumb src={src} />
            <RowMain title={s.name} detail={s.title} />
            <Muted numeric>{s.viewport}px</Muted>
            <SnapshotChip snapshot={s} />
          </Row>
        );
      })}
    </Rows>
  ),
};
