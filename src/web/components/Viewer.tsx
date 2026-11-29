import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ImageKind, Snapshot } from "../api";
import { shortcutKey } from "../shortcut";
import { snapshotSize } from "../snapshot-size";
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

type ImageUrl = (snapshotId: number, kind: ImageKind) => string;

function Uncompared({ snapshot: s, imageUrl }: { snapshot: Snapshot; imageUrl: ImageUrl }) {
  if (!s.image && !s.baseline) return <p className={styles.detail}>Not captured yet.</p>;
  const src = imageUrl(s.id, s.image ? "current" : "baseline");
  return (
    <Figure caption={s.status === "removed" ? "Baseline (story no longer exists)" : "This build"}>
      <img className={styles.shot} src={src} alt={`${s.title} ${s.name}`} />
    </Figure>
  );
}

function SideBySide({ baseline, image }: { baseline: string; image: string }) {
  return (
    <div className={styles.side}>
      <Figure caption="Baseline">
        <img className={styles.shot} src={baseline} alt="Baseline" />
      </Figure>
      <Figure caption="This build">
        <img className={styles.shot} src={image} alt="This build" />
      </Figure>
    </div>
  );
}

function Swipe({ baseline, image }: { baseline: string; image: string }) {
  const [swipe, setSwipe] = useState(50);
  return (
    <Figure caption="Baseline on the left, this build on the right">
      <div className={styles.stack}>
        <img className={styles.shot} src={baseline} alt="Baseline" />
        <img
          className={styles.shot}
          src={image}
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
}

function Highlight({ snapshot: s, image, diff }: { snapshot: Snapshot; image: string; diff?: string }) {
  // The diff spans both images, so it can be wider than this one.
  const [maskRatio, setMaskRatio] = useState(1);
  return (
    <Figure caption={`This build, with ${s.diffPixels?.toLocaleString()} differing pixels highlighted`}>
      <div className={styles.stack}>
        <img className={cx(styles.shot, styles.dimmed)} src={image} alt="This build" />
        <img
          className={styles.overlay}
          src={diff}
          alt="Differences"
          style={{ width: `${maskRatio * 100}%` }}
          onLoad={(e) => s.width && setMaskRatio(e.currentTarget.naturalWidth / s.width)}
        />
      </div>
    </Figure>
  );
}

function Stage({
  snapshot: s,
  mode,
  imageUrl,
}: {
  snapshot: Snapshot;
  mode: ViewerMode;
  imageUrl: ImageUrl;
}) {
  if (s.status === "error") return <ErrorNote>This story failed to render: {s.error}</ErrorNote>;
  if (s.status !== "changed" || !s.baseline || !s.image)
    return <Uncompared snapshot={s} imageUrl={imageUrl} />;
  const baseline = imageUrl(s.id, "baseline");
  const image = imageUrl(s.id, "current");
  if (mode === "side") return <SideBySide baseline={baseline} image={image} />;
  if (mode === "swipe") return <Swipe baseline={baseline} image={image} />;
  return <Highlight snapshot={s} image={image} diff={s.diff ? imageUrl(s.id, "diff") : undefined} />;
}

function ReviewButtons({
  review,
  onToggle,
}: {
  review: Review;
  onToggle: (value: "accepted" | "rejected") => void;
}) {
  return (
    <>
      <Button variant="reject" aria-pressed={review === "rejected"} onClick={() => onToggle("rejected")}>
        {review === "rejected" ? "Rejected" : "Reject"}
      </Button>
      <Button variant="accept" aria-pressed={review === "accepted"} onClick={() => onToggle("accepted")}>
        {review === "accepted" ? "Accepted" : "Accept"}
      </Button>
    </>
  );
}

function ModeSwitch({ mode, onChange }: { mode: ViewerMode; onChange: (mode: ViewerMode) => void }) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a labelled group of toggle buttons, not a form fieldset
    <div className={styles.segmented} role="group" aria-label="Comparison mode">
      {(Object.keys(MODE_LABEL) as ViewerMode[]).map((m) => (
        <button
          type="button"
          key={m}
          className={styles.segment}
          aria-pressed={mode === m}
          onClick={() => onChange(m)}
        >
          {MODE_LABEL[m]}
        </button>
      ))}
    </div>
  );
}

function useKeys(actions: Map<string, () => void>) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const key = shortcutKey(e);
      if (key !== null) actions.get(key)?.();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [actions]);
}

/** A modal <dialog> keeps focus inside, makes the page behind it inert and returns focus when it closes. */
function useModal(onClose: () => void) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || dialog.open) return;
    const opener = document.activeElement;
    dialog.showModal();
    dialog.focus();
    return () => {
      dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);
  const onCancel = (event: React.SyntheticEvent) => {
    event.preventDefault();
    onClose();
  };
  return { ref, onCancel };
}

export function Viewer(props: {
  snapshot: Snapshot;
  list: Snapshot[];
  imageUrl: ImageUrl;
  canReview: boolean;
  initialMode?: ViewerMode;
  onNavigate: (id: number) => void;
  onClose: () => void;
  onReview: (value: Review) => void;
  error?: string | null;
}) {
  const { snapshot: s, list, imageUrl, onNavigate, onClose, onReview } = props;
  const modal = useModal(onClose);
  const comparable = s.status === "changed" && s.baseline && s.image;
  const [mode, setMode] = useState<ViewerMode>(props.initialMode ?? "diff");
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

  useKeys(
    useMemo(() => {
      const next = () => go(1);
      const previous = () => go(-1);
      const keys = new Map<string, () => void>([
        ["ArrowRight", next],
        ["j", next],
        ["ArrowLeft", previous],
        ["k", previous],
        ["1", () => setMode("diff")],
        ["2", () => setMode("side")],
        ["3", () => setMode("swipe")],
      ]);
      if (reviewable) {
        keys.set("a", () => toggle("accepted"));
        keys.set("r", () => toggle("rejected"));
      }
      return keys;
    }, [go, toggle, reviewable]),
  );

  return (
    <dialog
      ref={modal.ref}
      className={styles.viewer}
      aria-label={`${s.title} ${s.name}`}
      tabIndex={-1}
      onCancel={modal.onCancel}
    >
      <header className={styles.bar}>
        <Button variant="quiet" onClick={onClose}>
          Close
        </Button>
        <div className={styles.title}>
          <strong>{s.name}</strong>
          <span className={styles.detail}>
            {[s.title, snapshotSize(s), `${index + 1} of ${list.length}`].filter(Boolean).join(", ")}
          </span>
        </div>
        {comparable && <ModeSwitch mode={mode} onChange={setMode} />}
        <span className={styles.spacer} />
        <Button onClick={() => go(-1)} disabled={index <= 0}>
          Previous
        </Button>
        <Button onClick={() => go(1)} disabled={index >= list.length - 1}>
          Next
        </Button>
        {reviewable && <ReviewButtons review={s.review} onToggle={toggle} />}
      </header>
      {props.error && (
        <div className={styles.error}>
          <ErrorNote>{props.error}</ErrorNote>
        </div>
      )}
      <div className={styles.stage}>
        <Stage key={s.id} snapshot={s} mode={mode} imageUrl={imageUrl} />
      </div>
      <footer className={styles.foot}>
        {s.reviewedBy ? `${s.review === "accepted" ? "Accepted" : "Rejected"} by ${s.reviewedBy}. ` : ""}
        Keys: arrows to move, {reviewable ? "A to accept, R to reject, " : ""}1–3 to switch view, Esc to
        close.
      </footer>
    </dialog>
  );
}
