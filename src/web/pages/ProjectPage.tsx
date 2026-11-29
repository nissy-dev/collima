import { useEffect, useState } from "react";
import {
  api,
  type Build,
  type BuildFilter,
  type BuildPage,
  inProgress,
  type Project,
  projectPath,
  STATUS_LABEL,
  storybookPath,
  timeAgo,
  useResource,
} from "../api";
import { joinBuildPages } from "../build-pages";
import { Button, ButtonLink } from "../components/Button";
import { StatusChip } from "../components/Chip";
import { ErrorNote } from "../components/ErrorNote";
import { Crumbs, Page, PageHead } from "../components/Page";
import { Row, RowMain, Rows } from "../components/Rows";
import { SearchBox, Toolbar } from "../components/SearchBox";
import { SetupSnippet } from "../components/SetupSnippet";
import { Lede, Muted } from "../components/Text";
import { useDebounced, useSearchParam } from "../url";
import styles from "./ProjectPage.module.css";

const SEARCH_DELAY_MS = 300;
/** MAX_BUILD_QUERY_LENGTH in src/worker/build-list.ts. */
const MAX_SEARCH_LENGTH = 200;

function ProjectHead({
  project,
  readOnly,
  hasBuilds,
}: {
  project: Project;
  readOnly: boolean;
  hasBuilds: boolean;
}) {
  const [token, setToken] = useState<string | null>(null);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const replaceToken = async () => {
    if (!confirm("Replace the upload token? CI keeps failing until you update the VRT_TOKEN secret.")) return;
    setTokenError(null);
    try {
      const res = await api<{ token: string }>(`/api/projects/${project.id}/token`, { method: "POST" });
      setToken(res.token);
    } catch (err) {
      setTokenError(err instanceof Error ? err.message : "Could not replace the upload token.");
    }
  };
  return (
    <>
      <Crumbs items={[{ href: "/", label: readOnly ? "Demo" : "Projects" }]} />
      <PageHead
        title={project.name}
        detail={
          <Muted as="p">
            {project.repo ?? "No repository linked"}, baseline branch {project.defaultBranch}
          </Muted>
        }
        actions={
          <>
            {hasBuilds && project.capture === "storybook" && (
              <ButtonLink href={storybookPath(project.id, readOnly)} target="_blank" rel="noreferrer">
                Open latest Storybook
              </ButtonLink>
            )}
            {!readOnly && <Button onClick={replaceToken}>Replace upload token</Button>}
          </>
        }
      />
      {!readOnly && token && (
        <SetupSnippet token={token} origin={location.origin} capture={project.capture} />
      )}
      {tokenError && <ErrorNote>{tokenError}</ErrorNote>}
    </>
  );
}

function useBuildFilter(): [BuildFilter, string, (text: string) => void, (status: string) => void] {
  const [q, setQ] = useSearchParam("q");
  const [status, setStatus] = useSearchParam("status");
  const [text, setText] = useState(q);
  const settled = useDebounced(text, SEARCH_DELAY_MS);
  useEffect(() => setQ(settled.trim()), [settled, setQ]);
  return [{ q, status }, text, setText, setStatus];
}

function BuildFilters(props: {
  text: string;
  status: string;
  onText: (text: string) => void;
  onStatus: (status: string) => void;
}) {
  return (
    <Toolbar>
      <SearchBox
        label="Search branch, PR, commit or message"
        value={props.text}
        onChange={props.onText}
        maxLength={MAX_SEARCH_LENGTH}
      />
      <select
        aria-label="Status"
        value={props.status}
        onChange={(event) => props.onStatus(event.target.value)}
      >
        <option value="">Any status</option>
        {Object.entries(STATUS_LABEL).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
    </Toolbar>
  );
}

function snapshotSummary(b: Build): string {
  if (b.changes) return `${b.changes} of ${b.total} changed`;
  return b.total ? `${b.total} snapshots` : "";
}

function BuildRow({ build: b }: { build: Build }) {
  return (
    <Row href={`/builds/${b.id}`}>
      <span className={styles.build}>
        <span className={styles.number}>
          <Muted numeric>#{b.number}</Muted>
        </span>
        <span className={styles.main}>
          <RowMain
            title={b.message?.split("\n")[0] || b.branch}
            detail={`${b.branch} at ${b.commit.slice(0, 7)}${b.pr ? `, pull request #${b.pr}` : ""}`}
          />
        </span>
        <span className={styles.meta}>
          <span className={styles.count}>
            <Muted numeric>{snapshotSummary(b)}</Muted>
          </span>
          <span className={styles.time}>
            <Muted>{timeAgo(b.createdAt)}</Muted>
          </span>
          <span className={styles.status}>
            <StatusChip status={b.status} outdated={b.outdated} />
          </span>
        </span>
      </span>
    </Row>
  );
}

interface LoadedPages {
  path: string;
  builds: Build[];
  next: number | null;
}

function useLaterPages(
  id: string,
  readOnly: boolean,
  filter: BuildFilter,
  path: string,
  first: BuildPage | null,
  firstIsCurrent: boolean,
) {
  const [later, setLater] = useState<LoadedPages | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (later && later.path !== path) setLater(null);
  const current = later?.path === path && firstIsCurrent ? later : null;
  const next = current ? current.next : firstIsCurrent ? (first?.next ?? null) : null;
  const loadMore = async () => {
    if (next === null) return;
    setLoading(true);
    setError(null);
    try {
      const page = await api<BuildPage>(projectPath(id, readOnly, { ...filter, before: next }));
      const loaded = current?.builds ?? first?.builds ?? [];
      setLater({ path, builds: [...loaded, ...page.builds], next: page.next });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load older builds.");
    } finally {
      setLoading(false);
    }
  };
  return { builds: current?.builds ?? [], next, loading, error, loadMore };
}

function EmptyBuilds({ filtered }: { filtered: boolean }) {
  if (filtered) return <Lede>No build matches this search.</Lede>;
  return <Lede>No builds yet. Builds appear here when your CI uploads with this project's token.</Lede>;
}

function SearchFailed({ message, onClear }: { message: string; onClear: (() => void) | null }) {
  return (
    <>
      <ErrorNote>{message}</ErrorNote>
      {onClear && <Button onClick={onClear}>Clear the search</Button>}
    </>
  );
}

function BuildList({
  builds,
  filtered,
  later,
  refreshError,
  busy,
}: {
  builds: Build[];
  filtered: boolean;
  later: ReturnType<typeof useLaterPages>;
  refreshError: string | null;
  busy: boolean;
}) {
  return (
    <>
      {refreshError && <ErrorNote>{refreshError}</ErrorNote>}
      {busy && <Muted as="p">Searching…</Muted>}
      <div className={busy ? styles.busy : undefined} aria-busy={busy} inert={busy}>
        {builds.length === 0 ? (
          <EmptyBuilds filtered={filtered} />
        ) : (
          <Rows>
            {builds.map((b) => (
              <BuildRow key={b.id} build={b} />
            ))}
          </Rows>
        )}
      </div>
      {later.error && <ErrorNote>{later.error}</ErrorNote>}
      {later.next !== null && (
        <div className={styles.more}>
          <Button onClick={later.loadMore} disabled={later.loading}>
            {later.loading ? "Loading…" : "Show older builds"}
          </Button>
        </div>
      )}
    </>
  );
}

export function ProjectPage({ id, readOnly = false }: { id: string; readOnly?: boolean }) {
  const [filter, text, setText, setStatus] = useBuildFilter();
  const path = projectPath(id, readOnly, filter);
  const { data, current, error } = useResource<BuildPage>(
    path,
    (d) => d.builds.length === 0 || d.builds.some((b) => inProgress(b.status)),
    { keepPrevious: true },
  );
  const later = useLaterPages(id, readOnly, filter, path, data, current);

  const filtered = Boolean(filter.q || filter.status);
  const clearSearch = filtered
    ? () => {
        setText("");
        setStatus("");
      }
    : null;
  if (!data) {
    return error ? (
      <Page>
        <SearchFailed message={error.message} onClear={clearSearch} />
      </Page>
    ) : null;
  }
  const failed = error && !current ? error.message : null;
  const builds = failed ? [] : joinBuildPages(data.builds, later.builds);
  const showFilters = builds.length > 0 || filtered;

  return (
    <Page>
      <ProjectHead project={data.project} readOnly={readOnly} hasBuilds={showFilters} />
      {showFilters && (
        <BuildFilters text={text} status={filter.status ?? ""} onText={setText} onStatus={setStatus} />
      )}
      {failed ? (
        <SearchFailed message={failed} onClear={clearSearch} />
      ) : (
        <BuildList
          builds={builds}
          filtered={filtered}
          later={later}
          refreshError={error?.message ?? null}
          busy={!current}
        />
      )}
    </Page>
  );
}
