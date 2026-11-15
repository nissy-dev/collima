import { useCallback, useEffect, useState } from "react";
import type { Snapshot } from "../api";
import { Button } from "./Button";
import { cx } from "./cx";
import { ErrorNote } from "./ErrorNote";
import styles from "./Viewer.module.css";

export type ViewerMode = "diff" | "side" | "swipe";
export type Review = "accepted" | "rejected" | null;

const MODE_LABEL: Record<ViewerMode, string> = {
  diff: "Highlight",
  side: "Side by side",
  swipe: "Swipe",
};

function Figure({ caption, children }: { caption: string; children: React.ReactNode }) {
  return (
    <figure className={styles.figure}>
      <figcaption className={styles.caption}>{caption}</figcaption>
      {children}
    </figure>
  );
}

/** Full-screen comparison of one snapshot with its baseline. */
export function Viewer(props: {
  snapshot: Snapshot;
  /** The snapshots Previous / Next step through. */
  list: Snapshot[];
  /** URL of a stored image, given its hash. */
  imageUrl: (hash: string) => string;
  canReview: boolean;
  initialMode?: ViewerMode;
  onNavigate: (id: number) => void;
  onClose: () => void;
  onReview: (value: Review) => void;
}) {
  const { snapshot: s, list, imageUrl, onNavigate, onClose, onReview } = props;
  const comparable = s.status === "changed" && s.baseline && s.image;
  const [mode, setMode] = useState<ViewerMode>(props.initialMode ?? "diff");
  const [swipe, setSwipe] = useState(50);
  // The diff mask covers both images, so it can be wider than this build's screenshot.
  const [maskRatio, setMaskRatio] = useState(1);
  const index = list.findIndex((x) => x.id === s.id);
  const reviewable = props.canReview && (s.status === "changed" || s.status === "new");

  const go = useCallback(
    (delta: number) => {
      const next = list[index + delta];
      if (next) onNavigate(next.id);
    },
    [list, index, onNavigate],
  );
  const toggle = useCallback(
    (value: "accepted" | "rejected") => onReview(s.review === value ? null : value),
    [onReview, s.review],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowRight" || e.key === "j") go(1);
      else if (e.key === "ArrowLeft" || e.key === "k") go(-1);
      else if (e.key === "1") setMode("diff");
      else if (e.key === "2") setMode("side");
      else if (e.key === "3") setMode("swipe");
      else if (reviewable && e.key === "a") toggle("accepted");
      else if (reviewable && e.key === "r") toggle("rejected");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, onClose, toggle, reviewable]);

  const shot = (hash: string | null | undefined) => (hash ? imageUrl(hash) : undefined);
  let stage: React.ReactNode;
  if (s.status === "error") {
    stage = <ErrorNote>This story failed to render: {s.error}</ErrorNote>;
  } else if (!comparable) {
    const hash = s.image ?? s.baseline;
    stage = hash ? (
      <Figure caption={s.status === "removed" ? "Baseline (story no longer exists)" : "This build"}>
        <img className={styles.shot} src={imageUrl(hash)} alt={`${s.title} ${s.name}`} />
      </Figure>
    ) : (
      <p className={styles.detail}>Not captured yet.</p>
    );
  } else if (mode === "side") {
    stage = (
      <div className={styles.side}>
        <Figure caption="Baseline">
          <img className={styles.shot} src={shot(s.baseline)} alt="Baseline" />
        </Figure>
        <Figure caption="This build">
          <img className={styles.shot} src={shot(s.image)} alt="This build" />
        </Figure>
      </div>
    );
  } else if (mode === "swipe") {
    stage = (
      <Figure caption="Baseline on the left, this build on the right">
        <div className={styles.stack}>
          <img className={styles.shot} src={shot(s.baseline)} alt="Baseline" />
          <img
            className={styles.shot}
            src={shot(s.image)}
            alt="This build"
            style={{ clipPath: `inset(0 0 0 ${swipe}%)` }}
          />
          <span className={styles.swipeLine} style={{ left: `${swipe}%` }} />
          <input
            className={styles.swipeInput}
            type="range"
            min={0}
            max={100}
            value={swipe}
            aria-label="Swipe position"
            onChange={(e) => setSwipe(Number(e.target.value))}
          />
        </div>
      </Figure>
    );
  } else {
    stage = (
      <Figure caption={`This build, with ${s.diffPixels?.toLocaleString()} differing pixels highlighted`}>
        <div className={styles.stack}>
          <img className={cx(styles.shot, styles.dimmed)} src={shot(s.image)} alt="This build" />
          <img
            className={styles.overlay}
            src={shot(s.diff)}
            alt="Differences"
            style={{ width: `${maskRatio * 100}%` }}
            onLoad={(e) => s.width && setMaskRatio(e.currentTarget.naturalWidth / s.width)}
          />
        </div>
      </Figure>
    );
  }

  return (
    <div className={styles.viewer} role="dialog" aria-modal="true" aria-label={`${s.title} ${s.name}`}>
      <header className={styles.bar}>
        <Button variant="quiet" onClick={onClose}>
          Close
        </Button>
        <div className={styles.title}>
          <strong>{s.name}</strong>
          <span className={styles.detail}>
            {s.title}, {s.viewport}px, {index + 1} of {list.length}
          </span>
        </div>
        {comparable && (
          // biome-ignore lint/a11y/useSemanticElements: a labelled group of toggle buttons, not a form fieldset
          <div className={styles.segmented} role="group" aria-label="Comparison mode">
            {(Object.keys(MODE_LABEL) as ViewerMode[]).map((m) => (
              <button
                type="button"
                key={m}
                className={styles.segment}
                aria-pressed={mode === m}
                onClick={() => setMode(m)}
              >
                {MODE_LABEL[m]}
              </button>
            ))}
          </div>
        )}
        <span className={styles.spacer} />
        <Button onClick={() => go(-1)} disabled={index <= 0}>
          Previous
        </Button>
        <Button onClick={() => go(1)} disabled={index >= list.length - 1}>
          Next
        </Button>
        {reviewable && (
          <>
            <Button
              variant="reject"
              aria-pressed={s.review === "rejected"}
              onClick={() => toggle("rejected")}
            >
              {s.review === "rejected" ? "Rejected" : "Reject"}
            </Button>
            <Button
              variant="accept"
              aria-pressed={s.review === "accepted"}
              onClick={() => toggle("accepted")}
            >
              {s.review === "accepted" ? "Accepted" : "Accept"}
            </Button>
          </>
        )}
      </header>
      <div className={styles.stage}>{stage}</div>
      <footer className={styles.foot}>
        {s.reviewedBy ? `${s.review === "accepted" ? "Accepted" : "Rejected"} by ${s.reviewedBy}. ` : ""}
        Keys: arrows to move, A to accept, R to reject, 1–3 to switch view, Esc to close.
      </footer>
    </div>
  );
}
