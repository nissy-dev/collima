import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { Button, ButtonLink } from "./Button";
import { StatusChip } from "./Chip";
import { ErrorNote } from "./ErrorNote";
import { Crumbs, Page, PageHead } from "./Page";
import { McpSnippet, SetupSnippet } from "./SetupSnippet";
import { Tabs } from "./Tabs";
import { Lede, Muted } from "./Text";

const meta = { title: "Components/Page", parameters: { layout: "fullscreen" } } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const BuildHeader: Story = {
  render: () => (
    <Page>
      <Crumbs
        items={[
          { href: "#projects", label: "Projects" },
          { href: "#demo", label: "design-system" },
        ]}
      />
      <PageHead
        title="Build #3"
        status={<StatusChip status="pending" />}
        detail={
          <Muted as="p">feature/green-button at 3333333, just now. Compared with build #2 on main.</Muted>
        }
        actions={
          <>
            <ButtonLink href="#storybook">Open Storybook</ButtonLink>
            <Button variant="accept">Accept all 2 remaining</Button>
          </>
        }
      />
      <ErrorNote>1 story failed to render</ErrorNote>
    </Page>
  ),
};

export const EmptyProject: Story = {
  render: () => (
    <Page>
      <PageHead
        title="design-system"
        detail={<Muted as="p">No repository linked, baseline branch main</Muted>}
      />
      <Lede>
        No builds yet. Builds appear here when your CI uploads a Storybook with this project's token.
      </Lede>
    </Page>
  ),
};

export const NewToken: Story = {
  render: () => (
    <Page>
      <SetupSnippet
        token="vrt_0123456789abcdef0123456789abcdef0123456789abcdef"
        origin="https://vrt.example.com"
        capture="storybook"
      />
    </Page>
  ),
};

export const NewTokenForScreenshotsFromCi: Story = {
  render: () => (
    <Page>
      <SetupSnippet
        token="vrt_0123456789abcdef0123456789abcdef0123456789abcdef"
        origin="https://vrt.example.com"
        capture="images"
      />
    </Page>
  ),
};

export const NewMcpToken: Story = {
  render: () => (
    <Page>
      <McpSnippet
        token="vrt_mcp_0123456789abcdef0123456789abcdef0123456789abcdef"
        origin="https://vrt.example.com"
      />
    </Page>
  ),
};

export const FilterTabs: Story = {
  render: function FilterTabsStory() {
    const [active, setActive] = useState("review");
    return (
      <Page>
        <Tabs
          tabs={[
            { key: "review", label: "To review", count: 2 },
            { key: "changed", label: "Changed", count: 2 },
            { key: "new", label: "New", count: 1 },
            { key: "unchanged", label: "Unchanged", count: 1284 },
          ]}
          active={active}
          onSelect={setActive}
        />
      </Page>
    );
  },
};
