import { type FormEvent, useState } from "react";
import { ApiError, api, type CaptureKind, type Project, timeAgo, useResource } from "../api";
import { Button } from "../components/Button";
import { StatusChip } from "../components/Chip";
import { ErrorNote } from "../components/ErrorNote";
import { Page, PageHead } from "../components/Page";
import { Row, RowMain, Rows } from "../components/Rows";
import { SetupSnippet } from "../components/SetupSnippet";
import { Lede, Muted } from "../components/Text";
import { PROJECT_ID_PATTERN } from "../project-id";
import styles from "./ProjectsPage.module.css";

interface Created {
  token: string;
  capture: CaptureKind;
}

function NewProject({ onCreated }: { onCreated: (created: Created) => void }) {
  const [form, setForm] = useState({
    id: "",
    repo: "",
    defaultBranch: "main",
    capture: "storybook" as CaptureKind,
  });
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const res = await api<{ token: string }>("/api/projects", { method: "POST", body: form });
      onCreated({ token: res.token, capture: form.capture });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not create the project.");
    }
  };

  const field = (key: "id" | "repo" | "defaultBranch") => ({
    value: form[key],
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [key]: e.target.value }),
  });
  return (
    <form className={styles.form} onSubmit={submit}>
      <div className={styles.field}>
        <label htmlFor="p-id">Project ID</label>
        <input id="p-id" placeholder="design-system" pattern={PROJECT_ID_PATTERN} required {...field("id")} />
      </div>
      <div className={styles.field}>
        <label htmlFor="p-repo">GitHub repository</label>
        <input id="p-repo" placeholder="owner/name (optional)" {...field("repo")} />
      </div>
      <div className={styles.field}>
        <label htmlFor="p-branch">Default branch</label>
        <input id="p-branch" required {...field("defaultBranch")} />
      </div>
      <div className={styles.field}>
        <label htmlFor="p-capture">Screenshots from (cannot change later)</label>
        <select
          id="p-capture"
          value={form.capture}
          onChange={(e) => setForm({ ...form, capture: e.target.value as CaptureKind })}
        >
          <option value="storybook">Storybook, captured by collima</option>
          <option value="images">CI, uploaded as PNG files</option>
        </select>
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

const CAPTURE_LABELS: Record<CaptureKind, string> = {
  storybook: "Storybook",
  images: "Screenshots from CI",
};

function ProjectRow({ project: p }: { project: Project }) {
  return (
    <Row href={`/projects/${p.id}`}>
      <RowMain title={p.name} detail={[CAPTURE_LABELS[p.capture], p.repo].filter(Boolean).join(", ")} />
      <Muted>
        {p.buildCount && p.lastBuildAt
          ? `${p.buildCount} ${p.buildCount === 1 ? "build" : "builds"}, last ${timeAgo(p.lastBuildAt)}`
          : "No builds yet"}
      </Muted>
      <span className={styles.status}>{p.lastStatus && <StatusChip status={p.lastStatus} />}</span>
    </Row>
  );
}

interface ProjectList {
  projects: Project[];
  githubReporting: boolean;
  usage: { browserMinutesToday: number; browserMinutesPerDay: number; retentionDays: number };
}

export function ProjectsPage() {
  const { data, current, error, reload } = useResource<ProjectList>("/api/projects");
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<Created | null>(null);
  if (error && !current) {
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
        actions={
          !empty &&
          !creating && (
            <Button
              onClick={() => {
                setCreated(null);
                setCreating(true);
              }}
            >
              New project
            </Button>
          )
        }
      />

      {empty && !creating && (
        <Lede>
          A project holds the screenshots of one Storybook, or the screenshots one test suite takes in CI.
          Create one to get the token your CI uses to upload builds.
        </Lede>
      )}
      {created && <SetupSnippet token={created.token} origin={location.origin} capture={created.capture} />}
      {error && <ErrorNote>{error.message}</ErrorNote>}
      {!created && (empty || creating) && (
        <NewProject
          onCreated={(project) => {
            setCreated(project);
            setCreating(false);
            reload();
          }}
        />
      )}

      {!empty && (
        <Rows>
          {data.projects.map((p) => (
            <ProjectRow key={p.id} project={p} />
          ))}
        </Rows>
      )}

      <ServiceNotes list={data} />
    </Page>
  );
}

export function DemoProjectsPage() {
  const { data, error } = useResource<{ projects: Project[] }>("/api/demo");
  if (error) {
    return (
      <Page>
        <ErrorNote>{error.message}</ErrorNote>
      </Page>
    );
  }
  if (!data) return null;
  return (
    <Page>
      <PageHead title="Demo projects" />
      <Lede>
        Read-only visual tests: a Storybook that collima captures, or the screenshots a test suite takes in
        CI. Open a build to see what changed.
      </Lede>
      <Rows>
        {data.projects.map((p) => (
          <ProjectRow key={p.id} project={p} />
        ))}
      </Rows>
    </Page>
  );
}

function ServiceNotes({ list }: { list: ProjectList }) {
  return (
    <>
      <Muted as="p" small>
        Browser time used today: {list.usage.browserMinutesToday} of {list.usage.browserMinutesPerDay}{" "}
        minutes. Builds are kept for {list.usage.retentionDays} days.
      </Muted>
      {!list.githubReporting && list.projects.length > 0 && (
        <Muted as="p" small>
          Commit statuses and pull request comments are off. Set the GITHUB_TOKEN secret on the Worker to turn
          them on.
        </Muted>
      )}
    </>
  );
}
