import { useCallback, useMemo, useState } from "react";
import { Link } from "wouter";
import {
  api,
  type BuildDetail,
  type BuildStatus,
  buildPath,
  type ImageKind,
  imagePath,
  inProgress,
  type Snapshot,
  timeAgo,
  useResource,
} from "../api";
import { passedSummary } from "../build-summary";
import { Button, ButtonLink } from "../components/Button";
import { StatusChip } from "../components/Chip";
import { ErrorNote } from "../components/ErrorNote";
import { Crumbs, Page, PageHead } from "../components/Page";
import { SearchBox, Toolbar } from "../components/SearchBox";
import { SnapshotList } from "../components/SnapshotList";
import { Tabs } from "../components/Tabs";
import { Lede, Muted } from "../components/Text";
import { type Review, Viewer } from "../components/Viewer";
import {
  failureMessage,
  type ReviewFailures,
  type ReviewTarget,
  reviewFailed,
  reviewSaved,
  unsettled,
} from "../review-failures";
import { groupByTitle, matchesSnapshot, snapshotsIn } from "../snapshot-search";
import { snapshotSize } from "../snapshot-size";
import { useSearchParam } from "../url";
import styles from "./BuildPage.module.css";

type Filter = "review" | "changed" | "new" | "removed" | "error" | "unchanged";

const FILTERS: {
  key: Filter;
  label: string;
  match: (s: Snapshot) => boolean;
}[] = [
  {
    key: "review",
    label: "To review",
    match: (s) => (s.status === "changed" || s.status === "new") && !s.review,
  },
  { key: "changed", label: "Changed", match: (s) => s.status === "changed" },
  { key: "new", label: "New", match: (s) => s.status === "new" },
  { key: "removed", label: "Removed", match: (s) => s.status === "removed" },
  { key: "error", label: "Errors", match: (s) => s.status === "error" },
  {
    key: "unchanged",
    label: "Unchanged",
    match: (s) => s.status === "unchanged",
  },
];

function BaselineNote({ baseline, running }: { baseline: BuildDetail["baseline"]; running: boolean }) {
  if (baseline) {
    return (
      <>
        Compared with <Link href={`/builds/${baseline.id}`}>build #{baseline.number}</Link> on{" "}
        {baseline.branch}.
      </>
    );
  }
  return running ? null : "No earlier build to compare with, so every snapshot is new.";
}

function Progress({ done, total }: { done: number; total: number }) {
  return (
    <div className={styles.progress} role="status">
      <progress className={styles.bar} value={done} max={total || 1} />
      <Muted>{total ? `Stored ${done} of ${total} snapshots` : "Reading the upload…"}</Muted>
    </div>
  );
}

type ReviewAction = (target: ReviewTarget, value: Review) => Promise<void>;

/** A failure stays until a review of the same snapshots is saved, so that moving on does not hide it. */
const confirmAcceptAll = (unreviewed: number) =>
  unreviewed === 1 ||
  confirm(
    `Accept all ${unreviewed} changes nobody has reviewed? To undo this, each one is changed back by hand.`,
  );

function useReview(id: string, reload: () => Promise<unknown>, data: BuildDetail | null) {
  const [failures, setFailures] = useState<ReviewFailures>(new Map());
  const [reason, setReason] = useState("");
  const review: ReviewAction = useCallback(
    async (target, value) => {
      try {
        await api(`/api/builds/${id}/review`, {
          method: "POST",
          body: { snapshotIds: target.snapshotIds, review: value },
        });
        setFailures((current) => reviewSaved(current, target));
        await reload();
      } catch (err) {
        setReason(err instanceof Error ? err.message : String(err));
        setFailures((current) => reviewFailed(current, target, value));
      }
    },
    [id, reload],
  );
  const shown = data ? unsettled(failures, data.snapshots, data.counts.unreviewed) : failures;
  return { review, actionError: failureMessage(shown, reason) };
}

function BuildHead({
  data,
  readOnly,
  reviewable,
  review,
}: {
  data: BuildDetail;
  readOnly: boolean;
  reviewable: boolean;
  review: ReviewAction;
}) {
  const { build, project, counts, baseline } = data;
  return (
    <>
      <Crumbs
        items={[
          { href: "/", label: readOnly ? "Demo" : "Projects" },
          { href: `/projects/${project.id}`, label: project.name },
        ]}
      />
      <PageHead
        title={`Build #${build.number}`}
        status={<StatusChip status={build.status} outdated={Boolean(data.newerBuild)} />}
        detail={
          <Muted as="p">
            {build.branch} at {build.commit.slice(0, 7)}, {timeAgo(build.createdAt)}.{" "}
            <BaselineNote baseline={baseline} running={inProgress(build.status)} />
          </Muted>
        }
        actions={
          <>
            {data.storybookUrl && (
              <ButtonLink href={data.storybookUrl} target="_blank" rel="noreferrer">
                Open Storybook
              </ButtonLink>
            )}
            {reviewable && counts.unreviewed > 0 && (
              <Button
                variant="accept"
                onClick={() => {
                  if (confirmAcceptAll(counts.unreviewed)) review({ label: "Accept all" }, "accepted");
                }}
              >
                Accept all {counts.unreviewed} remaining
              </Button>
            )}
          </>
        }
      />
    </>
  );
}

const REVIEWED_STATUSES: BuildStatus[] = ["pending", "accepted", "rejected"];

function NewerBuildNote({ data, readOnly }: { data: BuildDetail; readOnly: boolean }) {
  const { build, newerBuild } = data;
  if (!newerBuild || !REVIEWED_STATUSES.includes(build.status)) return null;
  return (
    <Lede>
      <Link href={`/builds/${newerBuild.id}`}>Build #{newerBuild.number}</Link> is newer on this branch
      {readOnly ? "." : ", so this one can no longer be reviewed."}
    </Lede>
  );
}

function BuildNotes({
  data,
  readOnly,
  actionError,
}: {
  data: BuildDetail;
  readOnly: boolean;
  actionError: string | null;
}) {
  const { build, counts, snapshots } = data;
  const running = inProgress(build.status);
  const done = snapshots.filter((s) => s.status !== "queued").length;
  return (
    <>
      {build.error && <ErrorNote>{build.error}</ErrorNote>}
      {actionError && <ErrorNote>{actionError}</ErrorNote>}
      <NewerBuildNote data={data} readOnly={readOnly} />
      {running && <Progress done={done} total={snapshots.length} />}
      {!running && build.status === "passed" && <Lede>{passedSummary(counts)}</Lede>}
    </>
  );
}

function useSnapshotFilter(snapshots: Snapshot[]) {
  const [filter, setFilter] = useState<Filter | null>(null);
  const [search, setSearch] = useSearchParam("q");
  const found = useMemo(() => snapshots.filter((s) => matchesSnapshot(s, search)), [snapshots, search]);
  const tabs = useMemo(
    () =>
      FILTERS.map((f) => ({
        ...f,
        count: found.filter(f.match).length,
      })).filter((f) => f.count > 0),
    [found],
  );
  const active = tabs.find((f) => f.key === filter) ?? tabs[0];
  const visible = useMemo(
    () => (active ? groupByTitle(found.filter(active.match)).flatMap((g) => g.snapshots) : []),
    [found, active],
  );
  return {
    search,
    setSearch,
    nothingFound: Boolean(search) && found.length === 0,
    tabs,
    active,
    setFilter,
    visible,
  };
}

function SnapshotFilters({ filter }: { filter: ReturnType<typeof useSnapshotFilter> }) {
  return (
    <>
      {(filter.tabs.length > 0 || filter.search) && (
        <Toolbar>
          <SearchBox label="Search snapshots" value={filter.search} onChange={filter.setSearch} />
        </Toolbar>
      )}
      {filter.nothingFound && <Lede>No snapshot matches this search.</Lede>}
      <Tabs tabs={filter.tabs} active={filter.active?.key} onSelect={filter.setFilter} />
    </>
  );
}

function useViewer(snapshots: Snapshot[], visible: Snapshot[]) {
  const [opened, setOpened] = useState<{ id: number; ids: number[] } | null>(null);
  const list = useMemo(() => (opened ? snapshotsIn(snapshots, opened.ids) : []), [snapshots, opened]);
  return {
    snapshot: list.find((s) => s.id === opened?.id) ?? null,
    list,
    open: (s: Snapshot) => setOpened({ id: s.id, ids: visible.map((v) => v.id) }),
    navigate: (snapshotId: number) => setOpened((current) => current && { ...current, id: snapshotId }),
    close: () => setOpened(null),
  };
}

export function BuildPage({ id, readOnly = false }: { id: string; readOnly?: boolean }) {
  const { data, current, error, reload } = useResource<BuildDetail>(buildPath(id, readOnly), (d) =>
    inProgress(d.build.status),
  );
  const { review, actionError } = useReview(id, reload, data);
  const snapshots = data?.snapshots ?? [];
  const filter = useSnapshotFilter(snapshots);
  const { visible } = filter;
  const viewer = useViewer(snapshots, visible);

  if (error && !current) {
    return (
      <Page>
        <ErrorNote>{error.message}</ErrorNote>
      </Page>
    );
  }
  if (!data) return null;
  const { build } = data;
  const reviewable = !readOnly && !data.newerBuild && REVIEWED_STATUSES.includes(build.status);
  const open = viewer.snapshot;
  const notice = actionError ?? (error ? `Could not refresh this build: ${error.message}` : null);
  const imageUrl = (snapshotId: number, kind: ImageKind) => imagePath(build.id, snapshotId, kind, readOnly);
  const thumbUrl = (s: Snapshot) => {
    if (s.image) return imageUrl(s.id, "current");
    return s.baseline ? imageUrl(s.id, "baseline") : null;
  };

  return (
    <Page>
      <BuildHead data={data} readOnly={readOnly} reviewable={reviewable} review={review} />
      <BuildNotes data={data} readOnly={readOnly} actionError={notice} />

      <SnapshotFilters filter={filter} />

      <SnapshotList snapshots={visible} thumbUrl={thumbUrl} onOpen={viewer.open} />

      {open && (
        <Viewer
          snapshot={open}
          list={viewer.list}
          imageUrl={imageUrl}
          canReview={reviewable}
          onNavigate={viewer.navigate}
          onClose={viewer.close}
          error={notice}
          onReview={(value) =>
            review({ snapshotIds: [open.id], label: `${open.name} (${snapshotSize(open)})` }, value)
          }
        />
      )}
    </Page>
  );
}
