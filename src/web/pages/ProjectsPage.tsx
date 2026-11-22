import { type FormEvent, useState } from "react";
import { ApiError, api, type Project, timeAgo, useResource } from "../api";
import { Button } from "../components/Button";
import { StatusChip } from "../components/Chip";
import { ErrorNote } from "../components/ErrorNote";
import { Page, PageHead } from "../components/Page";
import { Row, RowMain, Rows } from "../components/Rows";
import { SetupSnippet } from "../components/SetupSnippet";
import { Lede, Muted } from "../components/Text";
import styles from "./ProjectsPage.module.css";

function NewProject({ onCreated }: { onCreated: () => void }) {
  const [form, setForm] = useState({ id: "", repo: "", defaultBranch: "main" });
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const res = await api<{ token: string }>("/api/projects", { method: "POST", body: form });
      setToken(res.token);
      onCreated();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not create the project.");
    }
  };

  if (token) return <SetupSnippet token={token} origin={location.origin} />;

  const field = (key: keyof typeof form) => ({
    value: form[key],
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [key]: e.target.value }),
  });
  return (
    <form className={styles.form} onSubmit={submit}>
      <div className={styles.field}>
        <label htmlFor="p-id">Project ID</label>
        <input id="p-id" placeholder="design-system" pattern="[a-z0-9][a-z0-9-]*" required {...field("id")} />
      </div>
      <div className={styles.field}>
        <label htmlFor="p-repo">GitHub repository</label>
        <input id="p-repo" placeholder="owner/name (optional)" {...field("repo")} />
      </div>
      <div className={styles.field}>
        <label htmlFor="p-branch">Default branch</label>
        <input id="p-branch" required {...field("defaultBranch")} />
      </div>
      <Button variant="primary">Create project</Button>
      {error && (
        <div className={styles.error}>
          <ErrorNote>{error}</ErrorNote>
        </div>
      )}
    </form>
  );
}

export function ProjectsPage() {
  const { data, error, reload } = useResource<{
    projects: Project[];
    githubReporting: boolean;
    usage: { browserMinutesToday: number; browserMinutesPerDay: number; retentionDays: number };
  }>("/api/projects");
  const [creating, setCreating] = useState(false);
  if (error) {
    return (
      <Page>
        <ErrorNote>{error.message}</ErrorNote>
      </Page>
    );
  }
  if (!data) return null;
  const empty = data.projects.length === 0;

  return (
    <Page>
      <PageHead
        title="Projects"
        actions={!empty && !creating && <Button onClick={() => setCreating(true)}>New project</Button>}
      />

      {empty && !creating && (
        <Lede>
          A project holds the screenshots of one Storybook. Create one to get the token your CI uses to upload
          builds.
        </Lede>
      )}
      {(empty || creating) && <NewProject onCreated={reload} />}

      {!empty && (
        <Rows>
          {data.projects.map((p) => (
            <Row key={p.id} href={`/projects/${p.id}`}>
              <RowMain title={p.name} detail={p.repo} />
              <Muted>
                {p.buildCount && p.lastBuildAt
                  ? `${p.buildCount} ${p.buildCount === 1 ? "build" : "builds"}, last ${timeAgo(p.lastBuildAt)}`
                  : "No builds yet"}
              </Muted>
              <span className={styles.status}>{p.lastStatus && <StatusChip status={p.lastStatus} />}</span>
            </Row>
          ))}
        </Rows>
      )}

      <Muted as="p" small>
        Browser time used today: {data.usage.browserMinutesToday} of {data.usage.browserMinutesPerDay}{" "}
        minutes. Builds are kept for {data.usage.retentionDays} days.
      </Muted>

      {!data.githubReporting && !empty && (
        <Muted as="p" small>
          Commit statuses and pull request comments are off. Set the GITHUB_TOKEN secret on the Worker to turn
          them on.
        </Muted>
      )}
    </Page>
  );
}
