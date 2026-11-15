import { useState } from "react";
import { api, type Build, inProgress, type Project, timeAgo, useResource } from "../api";
import { Button, ButtonLink } from "../components/Button";
import { StatusChip } from "../components/Chip";
import { ErrorNote } from "../components/ErrorNote";
import { Crumbs, Page, PageHead } from "../components/Page";
import { Row, RowMain, Rows } from "../components/Rows";
import { SetupSnippet } from "../components/SetupSnippet";
import { Lede, Muted } from "../components/Text";

export function ProjectPage({ id }: { id: string }) {
  const { data, error } = useResource<{ project: Project; builds: Build[] }>(`/api/projects/${id}`, (d) =>
    d.builds.some((b) => inProgress(b.status)),
  );
  const [token, setToken] = useState<string | null>(null);
  if (error) {
    return (
      <Page>
        <ErrorNote>{error.message}</ErrorNote>
      </Page>
    );
  }
  if (!data) return null;
  const { project, builds } = data;

  const replaceToken = async () => {
    if (!confirm("Replace the upload token? CI keeps failing until you update the VRT_TOKEN secret.")) return;
    const res = await api<{ token: string }>(`/api/projects/${id}/token`, { method: "POST" });
    setToken(res.token);
  };

  return (
    <Page>
      <Crumbs items={[{ href: "/", label: "Projects" }]} />
      <PageHead
        title={project.name}
        detail={
          <Muted as="p">
            {project.repo ?? "No repository linked"}, baseline branch {project.defaultBranch}
          </Muted>
        }
        actions={
          <>
            {builds.length > 0 && (
              <ButtonLink href={`/api/projects/${id}/storybook`} target="_blank" rel="noreferrer">
                Open latest Storybook
              </ButtonLink>
            )}
            <Button onClick={replaceToken}>Replace upload token</Button>
          </>
        }
      />
      {token && <SetupSnippet token={token} origin={location.origin} />}

      {builds.length === 0 ? (
        <Lede>
          No builds yet. Builds appear here when your CI uploads a Storybook with this project's token.
        </Lede>
      ) : (
        <Rows>
          {builds.map((b) => (
            <Row key={b.id} href={`/builds/${b.id}`}>
              <Muted numeric>#{b.number}</Muted>
              <RowMain
                title={b.message?.split("\n")[0] || b.branch}
                detail={`${b.branch} at ${b.commit.slice(0, 7)}${b.pr ? `, pull request #${b.pr}` : ""}`}
              />
              <Muted numeric>
                {b.changes ? `${b.changes} of ${b.total} changed` : b.total ? `${b.total} snapshots` : ""}
              </Muted>
              <Muted>{timeAgo(b.createdAt)}</Muted>
              <StatusChip status={b.status} />
            </Row>
          ))}
        </Rows>
      )}
    </Page>
  );
}
