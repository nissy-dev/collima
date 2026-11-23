import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button, ButtonLink } from "./Button";
import { DEMO_DIFF } from "./fixtures";

const meta = {
  title: "Components/Button",
  component: Button,
  args: { children: "Replace upload token" },
} satisfies Meta<typeof Button>;

export default meta;
type Story = StoryObj<typeof meta>;

const diffLabel = DEMO_DIFF ? "Create a project" : "Create project";

export const Default: Story = {};
export const Primary: Story = { args: { variant: "primary", children: diffLabel } };
export const Quiet: Story = { args: { variant: "quiet", children: "Sign out" } };
export const Disabled: Story = { args: { disabled: true, children: "Next" } };
export const Accept: Story = { args: { variant: "accept", children: "Accept" } };
export const Accepted: Story = { args: { variant: "accept", "aria-pressed": true, children: "Accepted" } };
export const Reject: Story = { args: { variant: "reject", children: "Reject" } };
export const Rejected: Story = { args: { variant: "reject", "aria-pressed": true, children: "Rejected" } };

export const Block: Story = {
  args: { variant: "primary", block: true, children: "Sign in with GitHub" },
  decorators: [(Story) => <div style={{ width: 320 }}>{Story()}</div>],
};

export const AsLink: Story = {
  render: () => <ButtonLink href="#storybook">Open Storybook</ButtonLink>,
};
